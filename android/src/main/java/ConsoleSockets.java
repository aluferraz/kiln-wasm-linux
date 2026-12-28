package dev.kiln.linux;

import java.io.Closeable;
import java.io.IOException;
import java.net.*;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.*;
import org.json.*;
import org.mozilla.geckoview.GeckoResult;

// Commands arrive in order on the UI thread. Only the blocking socket work
// runs on the pool. Closing a session also interrupts its outstanding reads.
final class ConsoleSockets implements Closeable {
    private final ExecutorService pool = new ThreadPoolExecutor(0, 72, 20, TimeUnit.SECONDS,
            new SynchronousQueue<>());
    private final Map<Integer, Closeable> peers = new HashMap<>();
    private InetAddress address;
    private int session;
    private int next;

    static InetAddress privateAddress(String ip) throws Exception {
        String[] parts = ip.split("\\.", -1);
        if (parts.length != 4) throw new IllegalArgumentException();
        byte[] raw = new byte[4];
        for (int i=0; i<4; i++) {
            int n = Integer.parseInt(parts[i]);
            if (n < 0 || n > 255 || !Integer.toString(n).equals(parts[i])) throw new IllegalArgumentException();
            raw[i] = (byte)n;
        }
        InetAddress target = InetAddress.getByAddress(raw);
        if (!target.isSiteLocalAddress() || raw[3] == 0 || raw[3] == -1) throw new IllegalArgumentException();
        return target;
    }

    static boolean allowed(boolean tcp, int port) {
        return port == 9295 || (!tcp && (port == 987 || port == 9296 || port == 9297 || port == 9302));
    }

    private static String reply(Object value) {
        try {
            return new JSONObject().put("ok", true).put("value", value).toString();
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    private GeckoResult<Object> run(Callable<Object> task) {
        GeckoResult<Object> result = new GeckoResult<>();
        pool.execute(() -> {
            try { result.complete(reply(task.call())); }
            catch (Exception e) { result.complete("{}"); }
        });
        return result;
    }

    GeckoResult<Object> request(JSONObject message) {
        try {
            String op = message.getString("op");
            JSONArray args = message.getJSONArray("args");
            if (op.equals("start") && address == null) {
                address = privateAddress(args.getString(0));
                return GeckoResult.fromValue(reply(++session));
            }
            if (address == null || args.getInt(0) != session) throw new IllegalStateException();
            if (op.equals("stop")) {
                reset();
                return GeckoResult.fromValue(reply(null));
            }
            int key = args.getInt(1);
            if (op.equals("tcp") || op.equals("udp")) {
                boolean tcp = op.equals("tcp");
                if (!allowed(tcp, key) || peers.size() >= 32) throw new IllegalArgumentException();
                int id = ++next;
                InetSocketAddress target = new InetSocketAddress(address, key);
                Closeable peer = tcp ? new Socket() : new DatagramSocket(null);
                peers.put(id, peer);
                try {
                    return run(() -> {
                        try {
                            if (tcp) {
                                Socket socket = (Socket)peer;
                                socket.connect(target, 10000);
                                socket.setTcpNoDelay(true);
                            } else {
                                DatagramSocket socket = (DatagramSocket)peer;
                                socket.setBroadcast(false);
                                socket.setSoTimeout(60000);
                                socket.connect(target);
                            }
                            return id;
                        } catch (Exception error) {
                            peer.close();
                            throw error;
                        }
                    });
                } catch (RejectedExecutionException e) {
                    peers.remove(id);
                    peer.close();
                    throw e;
                }
            }
            Closeable peer = peers.get(key);
            if (peer == null) throw new IllegalStateException();
            if (op.equals("close")) {
                peers.remove(key).close();
                return GeckoResult.fromValue(reply(null));
            }
            return run(() -> exchange(peer, op, args));
        } catch (Exception e) {
            return GeckoResult.fromValue("{}");
        }
    }

    private static Object exchange(Closeable peer, String op, JSONArray args) throws Exception {
        boolean tcp = peer instanceof Socket;
        switch (op) {
            case "fin":
                ((Socket)peer).shutdownOutput();
                return null;
            case "read":
                byte[] input = new byte[tcp ? 32768 : 1473];
                int length;
                if (tcp) {
                    length = ((Socket)peer).getInputStream().read(input);
                    if (length < 0) return null;
                } else {
                    DatagramPacket packet = new DatagramPacket(input, input.length);
                    ((DatagramSocket)peer).receive(packet);
                    length = packet.getLength();
                }
                return Base64.getEncoder().encodeToString(java.util.Arrays.copyOf(input, length));
            case "write":
                String data = args.getString(2);
                if (data.length() > 43692) throw new IllegalArgumentException();
                byte[] bytes = Base64.getDecoder().decode(data);
                if (tcp) ((Socket)peer).getOutputStream().write(bytes);
                else {
                    if (bytes.length > 1472) throw new IllegalArgumentException();
                    ((DatagramSocket)peer).send(new DatagramPacket(bytes, bytes.length));
                }
                return null;
            default: throw new IllegalArgumentException();
        }
    }

    private void reset() {
        address = null;
        for (Closeable peer : peers.values()) {
            try { peer.close(); } catch (IOException ignored) {}
        }
        peers.clear();
    }

    public void close() {
        reset();
        pool.shutdownNow();
    }
}
