// Qt Quick mixes VBOs with client arrays (notably stencil clip meshes).
// Stage the latter at draw time, since a client can update storage after
// setting a pointer. The WebGL side only ever receives VBO offsets.
enum { MAX_ATTRS=16 };
struct mir_array {
  const void *address;
  GLint size;
  GLenum type;
  GLboolean normalized;
  GLsizei stride;
  GLuint staging;
};
static LOCAL GLuint array_buffer;
static LOCAL unsigned enabled_arrays,client_arrays;
static LOCAL struct mir_array arrays[MAX_ATTRS];
void glBindBuffer(GLenum target,GLuint value){
  if(target==GL_ARRAY_BUFFER)array_buffer=value;
  kiln_bind_buffer(target,value);
}
void glEnableVertexAttribArray(GLuint index){
  if(index<MAX_ATTRS)enabled_arrays|=1u<<index;
  kiln_enable_attrib(index);
}
void glDisableVertexAttribArray(GLuint index){
  if(index<MAX_ATTRS)enabled_arrays&=~(1u<<index);
  kiln_disable_attrib(index);
}
void glVertexAttribPointer(GLuint index, GLint size, GLenum type, GLboolean normalized,
                           GLsizei stride, const void *pointer) {
  if(index>=MAX_ATTRS || size<1 || size>4 || stride<0 || stride>255){
    error=GL_INVALID_VALUE; return;
  }
  if(array_buffer){
    client_arrays&=~(1u<<index);
    if((uintptr_t)pointer>LIMIT){error=GL_INVALID_OPERATION;return;}
    kiln_attrib_offset(index,size,type,normalized,stride,pointer);
    return;
  }
  struct mir_array *a=&arrays[index];
  a->address=pointer;
  a->size=size;
  a->type=type;
  a->normalized=normalized;
  a->stride=stride;
  client_arrays|=1u<<index;
}
void glDrawArrays(GLenum mode,GLint first,GLsizei count){
  unsigned active=enabled_arrays&client_arrays;
  if(!active || !count){kiln_draw_arrays(mode,first,count);return;}
  if(first<0 || count<0){error=GL_INVALID_VALUE;return;}
  for(unsigned mask=active;mask;mask&=mask-1){
    unsigned index=__builtin_ctz(mask);
    struct mir_array *a=&arrays[index];
    size_t component;
    switch(a->type){
      case GL_FLOAT:component=4;break;
      case GL_SHORT:case GL_UNSIGNED_SHORT:component=2;break;
      case GL_BYTE:case GL_UNSIGNED_BYTE:component=1;break;
      default:error=GL_INVALID_ENUM;goto restore;
    }
    size_t packed=component*a->size, stride=a->stride?(size_t)a->stride:packed;
    size_t length=((size_t)first+count-1)*stride+packed;
    if(!a->address || length>LIMIT){error=GL_INVALID_OPERATION;goto restore;}
    if(!a->staging)glGenBuffers(1,&a->staging);
    if(!a->staging){error=GL_OUT_OF_MEMORY;goto restore;}
    kiln_bind_buffer(GL_ARRAY_BUFFER,a->staging);
    glBufferData(GL_ARRAY_BUFFER,length,a->address,GL_STREAM_DRAW);
    kiln_attrib_offset(index,a->size,a->type,a->normalized,a->stride,NULL);
  }
  kiln_draw_arrays(mode,first,count);
restore:
  kiln_bind_buffer(GL_ARRAY_BUFFER,array_buffer);
}
void glDrawElements(GLenum mode,GLsizei count,GLenum type,const void *indices){
  if((uintptr_t)indices>LIMIT || (enabled_arrays&client_arrays)){
#ifdef KILN_MIR_X11
    TRACE("Mir EGL: indexed draw with client arrays is unsupported\n");
#endif
    error=GL_INVALID_OPERATION;
    return;
  }
  kiln_index_offset(mode,count,type,indices);
}
#ifdef KILN_MIR_APP
// Qt sets R/B swizzles before uploading its RGBA icon atlas. WebGL 2
// lacks sampler swizzles. Keep those two selectors per texture, and apply
// them to the client bytes at upload time without mutating the Qt image.
enum { MAX_SWIZZLES=128, MAX_UNITS=32 };
struct swizzle { GLuint id; unsigned mask; };
static struct swizzle swizzles[MAX_SWIZZLES];
static GLuint textures[MAX_UNITS],unit;
void glBindTexture(GLenum target,GLuint texture){
  if(target==GL_TEXTURE_2D && unit<MAX_UNITS)textures[unit]=texture;
  kiln_bind_texture(target,texture);
}
void glActiveTexture(GLenum which){
  unit=which-GL_TEXTURE0;
  kiln_active_texture(which);
}
void glDeleteTextures(GLsizei n,const GLuint *names){
  for(GLsizei i=0;i<n;i++){
    for(int j=0;j<MAX_SWIZZLES;j++)if(swizzles[j].id==names[i])swizzles[j]=(struct swizzle){0};
    for(int j=0;j<MAX_UNITS;j++)if(textures[j]==names[i])textures[j]=0;
  }
  kiln_delete_textures(n,names);
}
static struct swizzle *current_texture(int create){
  if(unit>=MAX_UNITS || !textures[unit])return NULL;
  struct swizzle *empty=NULL;
  for(int i=0;i<MAX_SWIZZLES;i++){
    if(swizzles[i].id==textures[unit])return swizzles+i;
    if(!swizzles[i].id)empty=swizzles+i;
  }
  if(!create || !empty)return NULL;
  empty->id=textures[unit];
  return empty;
}
static int mir_upload(unsigned op, const uint32_t *args,const void *p,size_t n){
  if(!p || !n || n>LIMIT || args[0]!=GL_TEXTURE_2D || args[6]!=GL_RGBA || args[7]!=GL_UNSIGNED_BYTE)return 0;
  struct swizzle *s=current_texture(0);
  if(!s || !s->mask)return 0;
  uint8_t *pixels=malloc(n);
  if(!pixels){error=GL_OUT_OF_MEMORY;return 1;}
  memcpy(pixels,p,n);
  for(size_t i=0;i<n;i+=4){
    uint8_t r=pixels[i];
    if(s->mask&1)pixels[i]=pixels[i+2];
    if(s->mask&2)pixels[i+2]=r;
  }
  call(op,args,pixels,n);
  free(pixels);
  return 1;
}
#endif
void glTexParameteri(GLenum target,GLenum key,GLint value){
#ifdef KILN_MIR_APP
  if(target==GL_TEXTURE_2D && (key==GL_TEXTURE_SWIZZLE_R || key==GL_TEXTURE_SWIZZLE_B)){
    if(value!=GL_RED && value!=GL_BLUE){error=GL_INVALID_ENUM;return;}
    struct swizzle *s=current_texture(1);
    if(!s){error=GL_INVALID_OPERATION;return;}
    if(key==GL_TEXTURE_SWIZZLE_R)s->mask=(s->mask&2)|(value==GL_BLUE);
    else s->mask=(s->mask&1)|((value==GL_RED)<<1);
    return;
  }
#endif
  // Qt sets the same mipmapped filter on both paths. Magnification
  // samples the base level and only admits LINEAR or NEAREST.
  if(key==GL_TEXTURE_MAG_FILTER && value>=GL_NEAREST_MIPMAP_NEAREST && value<=GL_LINEAR_MIPMAP_LINEAR)
    value=(value&1)?GL_LINEAR:GL_NEAREST;
  kiln_texture_param(target,key,value);
}

// Qt's GLES ABI links these symbols even when no compressed texture
// extensions are advertised. Kiln cannot upload such data.
void glCompressedTexImage2D(GLenum t,GLint level,GLenum fmt,GLsizei w,GLsizei h,GLint border,GLsizei n,const void *data){
  error=GL_INVALID_ENUM;
}
void glCompressedTexSubImage2D(GLenum t,GLint level,GLint x,GLint y,GLsizei w,GLsizei h,GLenum fmt,GLsizei n,const void *data){
  error=GL_INVALID_ENUM;
}
