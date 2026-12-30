// GL sync objects keep the browser's command-stream ordering. WebGL 2
// accepts only a zero client timeout. Poll from the guest for longer waits.
GLsync glFenceSync(GLenum condition, GLbitfield flags) {
  return (GLsync)(uintptr_t)call(M_fenceSync, ARGS(condition, flags), NULL, 0);
}
void glDeleteSync(GLsync sync) {
  if (sync)
    call(M_deleteSync, ARGS((uintptr_t)sync), NULL, 0);
}
GLenum glClientWaitSync(GLsync sync, GLbitfield flags, GLuint64 timeout) {
  for (;;) {
    GLenum state = call(M_clientWaitSync, ARGS((uintptr_t)sync, flags, 0), NULL, 0);
    if (state != GL_TIMEOUT_EXPIRED || !timeout)
      return state;
    flags = 0;
    if (timeout < 1000000)
      return GL_TIMEOUT_EXPIRED;
    usleep(1000);
    timeout -= 1000000;
  }
}
void glWaitSync(GLsync sync, GLbitfield flags, GLuint64 timeout) {
  if (timeout != GL_TIMEOUT_IGNORED) {
    error = GL_INVALID_VALUE;
    return;
  }
  call(M_waitSync, ARGS((uintptr_t)sync, flags), NULL, 0);
}
