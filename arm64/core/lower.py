"""Build Kiln's A64 JIT intrinsic library from the pinned Apache-2.0 CPU primitives.

Extract semantic kernels, not the fetch loop or the CPU instruction dispatcher.
The generated selectors run only at translation time. Each selected function
is linked as a direct Wasm import by the block compiler.
"""
from pathlib import Path
import re

root = Path('build/src/core')
source = (root/'decode.c').read_text()
simd = (root/'exec_fpsimd.c').read_text()
header = '''/* Modified from Sylirre's arm64emu-user for Kiln's block compiler. */
typedef int (*Intrinsic)(CPU *, u32);
extern unsigned code_epoch(void);
extern void commit_direct(CPU *);
'''
def group(s, name):
    start=s.index('void '+name+'(CPU *c, u32 insn) {')
    return s[s.index('{',start)+1:s.index('\n}',start)]

def handler(name, body, init=''):
    # The resident memory intrinsics in pages.c call these on a miss.
    scope='' if name in ('ldst_register','ldst_pair') else 'static '
    return f'''
static void operation_{name}(CPU *c,u32 insn) {{
{body}
}}
{scope}int emit_{name}(CPU *c,u32 operands) {{
    unsigned before=code_epoch();
    c->cur_insn_pc=c->pc;
    c->pc+=4;
    {init}
    operation_{name}(c,operands);
    commit_direct(c);
    return c->stop || c->halted || c->pc!=c->cur_insn_pc+4 ||
      c->esr[1]!=UINT64_MAX || before!=code_epoch();
}}
'''

def split(name, var, indent=4, prepend=''):
    s=group(source,name)
    prefix=s[:s.index('    if (')]
    branches=[]
    kernels=[]
    pattern=r'^'+' '*indent+r'if \(('+var+r'[^\n]+?)\) \{(.*?)^'+' '*indent+r'\}'
    for i,(condition,body) in enumerate(re.findall(pattern,s,re.M|re.S)):
        if name=='dp_register' and condition=='op24 == 0x1a':
            sub,select=split(name,'op21',8)
            kernels.append(sub)
            branches.append('if(op24==0x1a){unsigned op21=BITS(28,21);'+select+'}')
            continue
        key=var+'_'+str(i)
        kernels.append(handler(key,prefix+prepend+body))
        branches.append('if('+condition+')return emit_'+key+';')
    assert len(branches)=={'op24':4,'op21':4,'t':6}[var],var
    return ''.join(kernels),'\n'.join(branches)

d=source[:source.index('static void dp_immediate')]+header
d+=source[source.index('static u64 ldst_extended_offset'):source.index('static void loads_stores')]
d+=handler('illegal','undefined(c,insn);')
imm,imm_sel=split('dp_immediate','t')
reg,reg_sel=split('dp_register','op24')
d+=imm+reg
# Classify memory and vector operations once. Per-operation primitives
# implement the operand addressing, exception and lane semantics.
def select(body, init=''):
    handlers=[]
    def replace(match):
        name=match[1]
        handlers.append(handler(name,name+'(c,insn);',init))
        return 'return emit_'+name+';'
    code=re.sub(r'(\w+)\(c, insn\);\s*return;',replace,body)
    return ''.join(handlers),code

helpers,ld=select(group(source,'loads_stores'))
d+=helpers
ld=ld.replace('undefined(c, insn);','return emit_illegal;')
branch=group(source,'branch_system')
# Jumps are emitted directly by the JS compiler. System register access,
# barriers and architecture exceptions are separate runtime intrinsics.
for i,(kind,start,end) in enumerate([('trap','if (BITS(31, 24) == 0xd4)','if (BITS(31, 25) == 0x6b)'),('sys','if (BITS(31, 24) == 0xd5)',None)]):
    body=branch[branch.index(start):branch.index(end) if end else len(branch)]
    d+=handler(kind,body)
d+='''
extern Intrinsic lower_fp(u32 insn);
extern Intrinsic lower_data(u32 insn);
__attribute__((export_name("kiln_lower")))
Intrinsic lower(u32 insn){
    unsigned t=BITS(28,23),op24=BITS(28,24);
    switch(BITS(28,25)){
      case 8: case 9: {'''+imm_sel+'''}break;
      case 5: case 13: {'''+reg_sel+'''}break;
      case 4: case 6: case 12: case 14: {
        Intrinsic op=lower_data(insn);
        if(op)return op;
'''+ld+'''}break;
      case 7: case 15:return lower_fp(insn);
      case 10:case 11:
        if(BITS(31,24)==0xd4)return emit_trap;
        if(BITS(31,24)==0xd5)return emit_sys;
        break;
    }
    return emit_illegal;
}
'''
f=simd[:simd.index('void exec_fpsimd(CPU *c, u32 insn) {')]+header
body=group(simd,'exec_fpsimd')
i=body.index('/* Scalar floating-point')
helpers,fp=select(body[i:],body[:i])
assert len(helpers)>5000
f+=helpers+handler('bad_simd','fpsimd_undef(c,insn);')
f+='Intrinsic lower_fp(u32 insn){'+fp.replace('fpsimd_undef(c, insn);','return emit_bad_simd;')+'}\n'
for name,code in [('integer',d),('vector',f)]:
    assert 'exec_a64(' not in code and 'cpu_step(' not in code
    Path('build/'+name+'.c').write_text(code)

# Link-time branch intrinsics for first-tier Wasm templates. Each import
# is selected once, so a generated block has no opcode dispatch loop.
with Path('build/integer.c').open('a') as out:
    out.write(r'''
static int jump_imm(CPU *c, u32 op) {
    if (op >> 31) set_x(c,30,c->pc+4);
    c->pc += sign_extend(op & 0x3ffffff,26) << 2;
    return 1;
}
static int jump_cond(CPU *c, u32 op) {
    c->pc += cond_holds(c,op & 15) ? sign_extend((op >> 5) & 0x7ffff,19) << 2 : 4;
    return 1;
}
static int jump_zero(CPU *c, u32 op) {
    bool take = (reg_x_sz(c,op&31,op>>31)!=0) == ((op>>24)&1);
    c->pc += take ? sign_extend((op >> 5) & 0x7ffff,19) << 2 : 4;
    return 1;
}
static int jump_bit(CPU *c, u32 op) {
    unsigned bit = ((op >> 26) & 32) | ((op >> 19) & 31);
    bool take = ((reg_x(c,op&31)>>bit)&1) == ((op>>24)&1);
    c->pc += take ? sign_extend((op >> 5) & 0x3fff,14) << 2 : 4;
    return 1;
}
static int jump_reg(CPU *c, u32 op) {
    u64 target = reg_x(c,(op>>5)&31);
    if ((op & 0xfffffc1f)==0xd63f0000) set_x(c,30,c->pc+4);
    c->pc = target;
    return 1;
}
__attribute__((export_name("kiln_link")))
Intrinsic link_op(u32 op) {
    if ((op&0x7c000000)==0x14000000) return jump_imm;
    if ((op&0xff000010)==0x54000000) return jump_cond;
    if ((op&0x7e000000)==0x34000000) return jump_zero;
    if ((op&0x7e000000)==0x36000000) return jump_bit;
    switch (op&0xfffffc1f){
      case 0xd61f0000: case 0xd63f0000: case 0xd65f0000: return jump_reg;
    }
    return lower(op);
}
''')
