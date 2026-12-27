/* Some Wasm toolchains omit compiler-rt. LLVM may lower even the limb
 * multiply in the interpreter to __multi3 after optimization. Keep this
 * fallback outside the optimized units to avoid recursive lowering. */
#if defined(__wasm32__) && defined(__clang__)
typedef unsigned __int128 wide;
typedef unsigned long long word;
typedef unsigned int half;
__attribute__((weak,optnone)) wide __multi3(wide a, wide b) {
    word x = a, y = b;
    word lo = (word)(half)x * (half)y;
    word mid = (x >> 32) * (half)y + (lo >> 32);
    word carry = mid >> 32;
    mid = (word)(half)mid + (word)(half)x * (y >> 32);
    word hi = (x >> 32) * (y >> 32) + carry + (mid >> 32);
    hi += (word)(a >> 64) * y + (word)(b >> 64) * x;
    return ((wide)hi << 64) | (mid << 32) | (half)lo;
}
#endif
