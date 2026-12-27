/* Wasm has no hardware FP exception flags. Preserve the decoder's software
 * flags and report no extra information from the host. */
enum { FE_INVALID=1, FE_DIVBYZERO=2, FE_OVERFLOW=4, FE_UNDERFLOW=8,
       FE_INEXACT=16, FE_ALL_EXCEPT=31 };
static inline int fetestexcept(int mask) { (void)mask; return 0; }
static inline int feclearexcept(int mask) { (void)mask; return 0; }
