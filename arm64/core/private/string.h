/* Allow a freestanding wasm32 build with bulk memory enabled. */
#define memcpy __builtin_memcpy
#define memset __builtin_memset
#define memmove __builtin_memmove
