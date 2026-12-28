package dev.kiln.linux;

import android.app.Activity;
import android.util.Log;
import org.mozilla.geckoview.*;

public final class Main extends Activity implements WebExtension.MessageDelegate {
    private static GeckoRuntime runtime;
    private final GeckoSession session = new GeckoSession();
    private String entry;
    private final ConsoleSockets sockets = new ConsoleSockets();

    public void onCreate(android.os.Bundle state) {
        super.onCreate(state);
        if (runtime == null) runtime = GeckoRuntime.create(getApplicationContext(),
                new GeckoRuntimeSettings.Builder().consoleOutput(BuildConfig.DEBUG).build());
        GeckoView view = new GeckoView(this);
        setContentView(view);
        session.setNavigationDelegate(new GeckoSession.NavigationDelegate() {
            public GeckoResult<AllowOrDeny> onLoadRequest(GeckoSession s, LoadRequest r) {
                return GeckoResult.deny();
            }
            public GeckoResult<AllowOrDeny> onSubframeLoadRequest(GeckoSession s, LoadRequest r) {
                return GeckoResult.deny();
            }
        });
        session.open(runtime);
        view.setSession(session);
        runtime.getWebExtensionController().ensureBuiltIn(
            "resource://android/assets/extension/", "kiln@kiln.invalid"
        ).accept(extension -> {
            if (isDestroyed()) return;
            entry = extension.metaData.baseUrl + "index.html?distro=chiaki&cpus=2&mem=2048";
            session.getWebExtensionController().setMessageDelegate(extension, this, "kiln");
            session.load(new GeckoSession.Loader().uri(entry).flags(GeckoSession.LOAD_FLAGS_BYPASS_LOAD_URI_DELEGATE));
        }, error -> Log.e("Kiln", "Extension failed",error));
    }

    public GeckoResult<Object> onMessage(String name, Object message, WebExtension.MessageSender sender) {
        if (!name.equals("kiln") || sender.session != session || !sender.isTopLevel()
                || sender.environmentType != WebExtension.MessageSender.ENV_TYPE_EXTENSION
                || !sender.url.equals(entry) || !(message instanceof org.json.JSONObject))
            return GeckoResult.fromValue(null);
        return sockets.request((org.json.JSONObject)message);
    }

    public void onDestroy() {
        sockets.close();
        session.close();
        super.onDestroy();
    }
}
