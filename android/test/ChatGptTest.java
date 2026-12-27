package com.ailebutce.telefon;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.*;
import java.security.interfaces.RSAPublicKey;
import java.util.*;
import org.json.*;

/** ChatGpt.java against a stand-in for OpenAI on this computer. Run: android/test/run.sh */
public class ChatGptTest {
    static final List<String> seen = new ArrayList<>();
    static KeyPair key;
    static String nonce, answerTo = "ok", scope = "openid chatgpt.tokens.use.direct", refresh = "ok";
    static int refreshes, unauthorized;
    static String b64(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
    static String jwt(String aud, KeyPair k) throws Exception {
        String p = b64("{\"alg\":\"RS256\",\"kid\":\"k1\"}".getBytes()) + "." + b64(new JSONObject().put("iss", "https://auth.openai.com").put("aud", aud).put("sub", "u1").put("email", "a@example.com").put("nonce", nonce).put("exp", System.currentTimeMillis() / 1000 + 600).toString().getBytes());
        Signature s = Signature.getInstance("SHA256withRSA"); s.initSign(k.getPrivate()); s.update(p.getBytes());
        return p + "." + b64(s.sign());
    }
    static KeyPair signer;
    static void send(HttpExchange x, int status, String type, String body) throws java.io.IOException {
        if (!type.isEmpty()) x.getResponseHeaders().set("Content-Type", type); byte[] b = body.getBytes(StandardCharsets.UTF_8); x.sendResponseHeaders(status, b.length == 0 ? -1 : b.length); if (b.length > 0) x.getResponseBody().write(b); x.close();
    }
    static Map<String, String> q(String s) throws Exception { Map<String, String> m = new HashMap<>(); for (String p : s.split("&")) { int i = p.indexOf('='); m.put(p.substring(0, i), java.net.URLDecoder.decode(p.substring(i + 1), "UTF-8")); } return m; }
    static int get(String u) throws Exception { return ((HttpURLConnection) new URL(u).openConnection(java.net.Proxy.NO_PROXY)).getResponseCode(); }
    static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); System.out.println("ok  " + what); }
    static String fail(java.util.concurrent.Callable<?> c) throws Exception { try { c.call(); return "none"; } catch (ChatGpt.Failure e) { return e.code; } }

    static void signIn(ChatGpt g, String extra) throws Exception {
        String url = g.begin(); Map<String, String> q = q(url.substring(url.indexOf('?') + 1)); nonce = q.get("nonce"); seen.add(q.toString());
        String back = q.get("redirect_uri");
        Thread t = new Thread(() -> { try { check(get(back + "?code=x&state=wrong") == 404, "foreign state refused"); check(get(back.replace("/auth/callback", "/favicon.ico")) == 404, "other path refused"); get(back + "?state=" + q.get("state") + extra); } catch (Exception e) { e.printStackTrace(); } });
        t.start(); try { g.finish("page"); } finally { t.join(); }
    }

    public static void main(String[] a) throws Exception {
        KeyPairGenerator kg = KeyPairGenerator.getInstance("RSA"); kg.initialize(2048); key = signer = kg.generateKeyPair();
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/", x -> { try {
            String path = x.getRequestURI().getPath(), body = new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8), bearer = x.getRequestHeaders().getFirst("Authorization");
            RSAPublicKey pub = (RSAPublicKey) key.getPublic();
            if (path.endsWith("jwks.json")) send(x, 200, "application/json", "{\"keys\":[{\"kty\":\"RSA\",\"kid\":\"k1\",\"n\":\"" + b64(pub.getModulus().toByteArray()) + "\",\"e\":\"" + b64(pub.getPublicExponent().toByteArray()) + "\"}]}");
            else if (path.endsWith("openid-configuration")) send(x, 200, "application/json", "{\"revocation_endpoint\":\"" + ChatGpt.AUTH + "/revoke\"}");
            else if (path.equals("/revoke")) { seen.add("revoke " + body); send(x, 200, "text/plain", ""); }
            else if (path.endsWith("/oauth/token")) {
                Map<String, String> q = q(body); seen.add("token " + q);
                if (q.get("grant_type").equals("refresh_token")) { refreshes++; if (refresh.equals("bad")) { send(x, 400, "application/json", "{\"error\":\"invalid_grant\"}"); return; } }
                send(x, 200, "application/json", new JSONObject().put("access_token", "at" + refreshes).put("refresh_token", "rt" + refreshes).put("expires_in", 3600).put("scope", scope).put("id_token", jwt("cl1", signer)).toString());
            }
            else if (path.endsWith("/models")) { if (!("Bearer at" + refreshes).equals(bearer) || unauthorized-- > 0) { send(x, 401, "application/json", "{}"); return; }
                send(x, 200, "application/json", "{\"models\":[{\"slug\":\"gizli\",\"visibility\":\"hide\"},{\"slug\":\"yazi\",\"visibility\":\"list\",\"input_modalities\":[\"text\"]},{\"slug\":\"goren\",\"visibility\":\"list\",\"input_modalities\":[\"text\",\"image\"]}]}"); }
            else if (path.endsWith("/responses")) { seen.add("ask " + body);
                if (answerTo.equals("limit")) send(x, 200, "text/event-stream", "data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"code\":\"subscription_sharing_usage_limit_exceeded\"}}}\n\n");
                else if (answerTo.equals("plan")) send(x, 403, "application/json", "{\"error\":{\"code\":\"subscription_sharing_user_not_eligible\"}}");
                else if (answerTo.equals("cut")) send(x, 200, "text/event-stream", "data: {\"type\":\"response.output_text.delta\",\"delta\":\"yarım\"}\n\n");
                else if (answerTo.equals("whole")) send(x, 200, "", "data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"type\":\"reasoning\"},{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"FİLE;\"}]}]}}\n\n");
                else send(x, 200, "", "event: a\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"BİM;\"}\n\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"SÜT\\n\"}\n\ndata: {\"type\":\"response.completed\"}\n\n"); }
        } catch (Exception e) { e.printStackTrace(); } });
        s.setExecutor(java.util.concurrent.Executors.newCachedThreadPool()); s.start();
        ChatGpt.AUTH = "http://127.0.0.1:" + s.getAddress().getPort(); ChatGpt.API = ChatGpt.AUTH + "/v1";
        File dir = Files.createTempDirectory("cg").toFile();
        ChatGpt g = new ChatGpt(dir);
        List<byte[]> photo = Collections.singletonList(new byte[] {1, 2, 3});

        check(!g.connected(), "not connected at first");
        check(fail(() -> g.read("p", photo)).equals("signin"), "reading needs the sign-in");
        check(fail(() -> { signIn(g, "&error=access_denied"); return 0; }).equals("cancelled") && !g.connected(), "user said no");
        KeyPair other = kg.generateKeyPair(); signer = other;
        check(fail(() -> { signIn(g, "&code=c&client_id=cl1"); return 0; }).equals("other") && !g.connected(), "id token with a foreign signature refused");
        signer = key; scope = "openid";
        check(fail(() -> { signIn(g, "&code=c&client_id=cl1"); return 0; }).equals("plan") && !g.connected(), "without plan usage not connected");
        scope = "openid chatgpt.tokens.use.direct"; seen.clear();
        signIn(g, "&code=c");
        check(g.connected() && g.email().equals("a@example.com"), "connected");
        check(seen.get(0).contains("client_id=cl1") && !seen.get(0).contains("agent_name_hint"), "the registered client is used again");
        check(seen.get(1).contains("code_verifier=") && seen.get(1).contains("client_id=cl1"), "code exchange");
        seen.clear();
        check(g.read("talimat", photo).equals("BİM;SÜT\n"), "answer put together");
        JSONObject ask = new JSONObject(seen.get(0).substring(4));
        check(ask.getString("model").equals("goren") && !ask.getBoolean("store") && ask.getBoolean("stream"), "model that sees pictures, nothing stored");
        check(ask.getJSONArray("input").getJSONObject(0).getJSONArray("content").getJSONObject(1).getString("image_url").equals("data:image/jpeg;base64,AQID"), "photo sent");
        answerTo = "whole"; check(g.read("p", photo).equals("FİLE;"), "answer only in the last event"); answerTo = "ok";
        unauthorized = 1;
        check(g.read("p", photo).startsWith("BİM") && refreshes == 1, "refused token renewed once");
        check(new ChatGpt(dir).read("p", photo).startsWith("BİM"), "account survives a restart, with the new token");
        answerTo = "limit"; check(fail(() -> g.read("p", photo)).equals("limit"), "limit told");
        answerTo = "plan"; check(fail(() -> g.read("p", photo)).equals("plan"), "membership told");
        answerTo = "cut"; check(fail(() -> g.read("p", photo)).equals("net"), "half an answer is not an answer");
        answerTo = "ok"; unauthorized = 1; refresh = "bad";
        check(fail(() -> g.read("p", photo)).equals("signin") && !g.connected(), "ended session asks for the sign-in");
        refresh = "ok"; signIn(g, "&code=c&client_id=cl1"); seen.clear();
        check(g.disconnect() && !g.connected() && seen.get(0).startsWith("revoke ") && seen.get(0).contains("token=rt"), "disconnected here and at OpenAI");
        String url = g.begin(); g.cancel(); check(url.contains("client_id=dynamic_agent_client") && url.contains("agent_name_hint=Aile%20Butce") && url.contains("urn%3Auuid%3A"), "a new account registers anew");
        System.out.println("all passed"); System.exit(0);
    }
}
