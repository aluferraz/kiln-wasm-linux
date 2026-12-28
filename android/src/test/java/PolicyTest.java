package dev.kiln.linux;
public class PolicyTest {
  @org.junit.Test public void policyChecks() throws Exception {
    String[] valid = {"10.1.2.3","172.16.0.1","172.31.254.1","192.168.1.1"};
    String[] invalid = {"10.1.02.3","10.20.20.255","10.20.20.0","172.15.0.1","172.32.0.1","192.168.0.0/24","192.169.0.1","0.0.0.0","1.1.1.1","127.0.0.1","localhost","::1","10.1.2.3,10.3.4.5"};
    for(String ip:valid) if(!ConsoleSockets.privateAddress(ip).getHostAddress().equals(ip)) throw new AssertionError(ip);
    for(String ip:invalid){
      try { ConsoleSockets.privateAddress(ip); throw new AssertionError(ip); }
      catch (IllegalArgumentException expected) {}
    }
    int tcp=0,udp=0;
    for(int p=0;p<65536;p++) {
      if (ConsoleSockets.allowed(true,p))tcp++;
      if (ConsoleSockets.allowed(false,p))udp++;
    }
    if (tcp!=1 || udp!=5)throw new AssertionError();
    System.out.println("PASS 17 IP cases and 65536 TCP/UDP port pairs");
  }
}
