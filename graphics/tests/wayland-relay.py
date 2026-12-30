import os,socket,threading,sys
s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
path='/tmp/testgl-app' if sys.argv[1:]==['--app'] else '/tmp/testgl'
s.bind(path)
os.chmod(path,0o666)
s.listen()
c,_=s.accept()
def stdin():
 while True:
  buf=os.read(0,65536)
  if not buf:break
  c.sendall(buf)
threading.Thread(target=stdin,daemon=True).start()
while True:
 buf=c.recv(65536)
 if not buf:break
 sys.stdout.buffer.write(buf)
 sys.stdout.buffer.flush()
