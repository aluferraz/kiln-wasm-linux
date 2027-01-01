// Single-purpose guest Wasm tool. Mix fresh host entropy into Linux before
// any restored instance handles a request. No entropy is stored in the image.
__attribute__((import_module("linux"), import_name("syscall")))
extern int call(int,int,int,int,int,int,int);
__attribute__((export_name("_start"))) void start(void) {
  char seed[64];
  int fd=call(56,-100,(int)"/dev/random",1,0,0,0);
  int ok=fd>=0 && call(63,0,(int)seed,sizeof seed,0,0,0)==sizeof seed &&
    call(64,fd,(int)seed,sizeof seed,0,0,0)==sizeof seed &&
    call(29,fd,0x5207,0,0,0,0)==0;
  call(93,!ok,0,0,0,0,0);
}
