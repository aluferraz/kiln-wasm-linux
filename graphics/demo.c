// Ordinary EGL pbuffer client. No Kiln-specific headers or IPC calls.
#define EGL_NO_PLATFORM_SPECIFIC_TYPES
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static GLuint compile(GLenum kind, const char *version, const char *body) {
  GLuint shader = glCreateShader(kind);
  const char *source[] = {version, body};
  glShaderSource(shader, 2, source, NULL);
  glCompileShader(shader);
  GLint ok = 0;
  glGetShaderiv(shader, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    char log[1024];
    glGetShaderInfoLog(shader, sizeof log, NULL, log);
    printf("shader failed %s\n", log);
    exit(2);
  }
  return shader;
}
int main(int argc, char **argv) {
  int desktop = argc > 1 && !strcmp(argv[1], "--desktop");
  int offscreen = argc > 1 && !strcmp(argv[1], "--surfaceless");
  const int w = offscreen ? 1024 : 640, h = offscreen ? 640 : 400;
  EGLDisplay d = eglGetDisplay(EGL_DEFAULT_DISPLAY);
  if (offscreen) {
    PFNEGLGETPLATFORMDISPLAYEXTPROC get_display =
        (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
    if (!get_display) return 1;
    d = get_display(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
  }
  EGLConfig cfg;
  EGLint n = 0;
  const EGLint config[] = {EGL_SURFACE_TYPE,
                           EGL_PBUFFER_BIT,
                           EGL_RENDERABLE_TYPE,
                           desktop ? EGL_OPENGL_BIT : EGL_OPENGL_ES3_BIT,
                           EGL_RED_SIZE,
                           8,
                           EGL_NONE};
  const EGLint dims[] = {EGL_WIDTH, w, EGL_HEIGHT, h, EGL_NONE};
  const EGLint attribs[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
  if (!eglInitialize(d, NULL, NULL) || !eglBindAPI(desktop ? EGL_OPENGL_API : EGL_OPENGL_ES_API) ||
      !eglChooseConfig(d, config, &cfg, 1, &n) || !n)
    return 1;
  EGLSurface s = offscreen ? EGL_NO_SURFACE : eglCreatePbufferSurface(d, cfg, dims);
  EGLContext c = eglCreateContext(d, offscreen ? EGL_NO_CONFIG_KHR : cfg, EGL_NO_CONTEXT, attribs);
  if (!eglMakeCurrent(d, s, s, c)) {
    printf("EGL needs a browser GL device (0x%x)\n", eglGetError());
    return 1;
  }
  if (offscreen) {
    EGLint version;
    if (!eglQueryContext(d, c, EGL_CONTEXT_CLIENT_VERSION, &version) || version != 3 ||
        eglGetCurrentSurface(EGL_DRAW) != EGL_NO_SURFACE) return 4;
    GLuint texture, fbo;
    glGenTextures(1, &texture);
    glBindTexture(GL_TEXTURE_2D, texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) return 5;
  }
  printf("%s / %s\n", glGetString(GL_VERSION), glGetString(GL_RENDERER));
  const char *ver = desktop ? "#version 330 core\n" : "#version 300 es\nprecision highp float;\n";
  GLuint vs = compile(GL_VERTEX_SHADER, ver,
                      "layout(location=0) in vec2 p; out vec2 uv;"
                      "void main(){gl_Position=vec4(p,0.,1.); uv=p;}\n");
  GLuint fs = compile(GL_FRAGMENT_SHADER, ver,
                      "in vec2 uv; out vec4 color; uniform vec3 tint;"
                      "void main(){vec2 p=uv*vec2(1.6,1.); float r=length(p);"
                      "float a=atan(p.y,p.x); float w=sin(43.*r-5.*a);"
                      "float k=smoothstep(.06,.08,r)*(0.55+0.45*w);"
                      "color=vec4(mix(tint,vec3(.11,.28,.88),k),1.);}\n");
  GLuint prog = glCreateProgram();
  glAttachShader(prog, vs);
  glAttachShader(prog, fs);
  glLinkProgram(prog);
  GLint linked = 0;
  glGetProgramiv(prog, GL_LINK_STATUS, &linked);
  if (!linked) {
    char log[1024];
    glGetProgramInfoLog(prog, sizeof log, NULL, log);
    printf("link failed %s\n", log);
    return 2;
  }
  glUseProgram(prog);
  glUniform3f(glGetUniformLocation(prog, "tint"), 1.f, .4f, .2f);
  const GLfloat vertices[] = {-.87f, -.79f, .87f, -.79f, 0.f, .91f};
  GLuint buf;
  glGenBuffers(1, &buf);
  glBindBuffer(GL_ARRAY_BUFFER, buf);
  glBufferData(GL_ARRAY_BUFFER, sizeof vertices, vertices, GL_STATIC_DRAW);
  glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, NULL);
  glEnableVertexAttribArray(0);
  glViewport(0, 0, w, h);
  glClearColor(.04f, .08f, .16f, 1);
  glClear(GL_COLOR_BUFFER_BIT);
  if (offscreen && argc > 2 && !strcmp(argv[2], "--stress")) {
    // Force several pipeline drains and verify that scissor state and
    // draw ordering survive the final synchronous pixel read.
    glEnable(GL_SCISSOR_TEST);
    for (int i = 0; i < 128; ++i) {
      glScissor(i * 4, 1, 4, h - 2);
      glDrawArrays(GL_TRIANGLES, 0, 3);
    }
    glDisable(GL_SCISSOR_TEST);
  }
  glDrawArrays(GL_TRIANGLES, 0, 3);
  unsigned char center[4] = {0}, edge[4] = {0};
  glReadPixels(w / 2, h / 2, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, center);
  glReadPixels(2, 2, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, edge);
  GLenum err = glGetError();
  printf("center %u %u %u edge %u %u %u error 0x%x\n", center[0], center[1], center[2], edge[0],
         edge[1], edge[2], err);
  if (err || center[0] != 255 || abs(center[1] - 102) > 1 || abs(center[2] - 51) > 1 ||
      abs(edge[0] - 10) > 1 || abs(edge[1] - 20) > 1 || abs(edge[2] - 41) > 1 ||
      (!offscreen && !eglSwapBuffers(d, s)))
    return 3;
  if (offscreen) glFlush();
  glDeleteBuffers(1, &buf);
  glDeleteShader(vs);
  glDeleteShader(fs);
  glDeleteProgram(prog);
  eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
  eglDestroyContext(d, c);
  if (s) eglDestroySurface(d, s);
  eglTerminate(d);
  puts(desktop ? "Desktop GL readback passed" : "GLES readback passed");
  return 0;
}
