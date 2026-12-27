package com.ailebutce.telefon;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.RSAPublicKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Reads receipts with the user's own ChatGPT plan, the way OpenAI offers it to apps that run on the user's device:
 * developers.openai.com/siwc/token-sharing-open-source. The user signs in once in the browser; the tokens stay in this
 * app's private folder and never reach the page. No Android classes here, so it can be tested on a computer.
 */
final class ChatGpt {
    static String AUTH = "https://auth.openai.com", API = "https://api.openai.com/v1"; // tests point these at a stand-in
    private static final String ISSUER = "https://auth.openai.com", RESOURCE = "https://api.openai.com/v1", PLAN = "chatgpt.tokens.use.direct";
    private static final String SCOPES = "openid profile email offline_access resource.invoke " + PLAN;
    private static final long SIGN_IN_MS = 10 * 60000;

    /** `code`: signin (sign in again), limit, plan (this membership can't be used), net, cancelled, other. */
    static final class Failure extends Exception {
        final String code;
        Failure(String code, String detail) { super(detail); this.code = code; }
    }

    private final File host, account;
    ChatGpt(File dir) { host = new File(dir, "chatgpt-cihaz"); account = new File(dir, "chatgpt-hesap.json"); }

    synchronized boolean connected() { return saved().has("refresh_token"); }
    synchronized String email() { return saved().optString("email"); }

    // ---------- sign-in ----------

    private ServerSocket server;
    private String state, nonce, verifier, redirect;

    /** Starts listening on this phone and returns the address to open in the browser. */
    synchronized String begin() throws Failure {
        cancel();
        try { server = new ServerSocket(1455, 5, InetAddress.getByName("127.0.0.1")); }
        catch (IOException taken) {
            try { server = new ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")); } catch (IOException e) { throw new Failure("other", "no port"); }
        }
        redirect = "http://127.0.0.1:" + server.getLocalPort() + "/auth/callback";
        state = random(); nonce = random(); verifier = random();
        JSONObject a = saved();
        Map<String, String> q = new HashMap<String, String>();
        q.put("client_id", a.optString("client_id", "dynamic_agent_client"));
        if (!a.has("client_id")) q.put("agent_name_hint", "Aile Butce");
        if (a.has("id_token")) q.put("id_token_hint", a.optString("id_token"));
        if (a.has("email")) q.put("login_hint", a.optString("email"));
        q.put("ext_agent_host_id", hostId());
        q.put("response_type", "code");
        q.put("redirect_uri", redirect);
        q.put("scope", SCOPES);
        q.put("resource", RESOURCE);
        q.put("state", state);
        q.put("nonce", nonce);
        q.put("code_challenge_method", "S256");
        q.put("code_challenge", url64(sha256(verifier)));
        return AUTH + "/api/accounts/authorize?" + form(q);
    }

    void cancel() {
        ServerSocket s = server;
        server = null;
        if (s != null) try { s.close(); } catch (IOException e) { /* already closed */ }
    }

    /** Waits for the browser to come back with the user's answer and saves the account. */
    void finish(String page) throws Failure {
        ServerSocket s = server;
        if (s == null) throw new Failure("cancelled", "");
        Map<String, String> back = null;
        long until = System.currentTimeMillis() + SIGN_IN_MS;
        try {
            while (back == null) {
                s.setSoTimeout((int) Math.max(1, until - System.currentTimeMillis()));
                try (Socket c = s.accept()) {
                    c.setSoTimeout(5000);
                    String line = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8)).readLine();
                    String path = line == null || !line.startsWith("GET ") ? "" : line.split(" ")[1];
                    Map<String, String> q = path.startsWith("/auth/callback?") ? query(path.substring(15)) : null;
                    boolean ours = q != null && state.equals(q.get("state")); // another page on this phone could call this address too
                    byte[] body = (ours ? page : "").getBytes(StandardCharsets.UTF_8);
                    OutputStream out = c.getOutputStream();
                    out.write(((ours ? "HTTP/1.1 200 OK" : "HTTP/1.1 404 Not Found") + "\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: " + body.length + "\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                    out.write(body);
                    out.flush();
                    if (ours) back = q;
                } catch (SocketTimeoutException e) {
                    if (System.currentTimeMillis() >= until) throw new Failure("cancelled", "time out");
                } catch (IOException e) { if (s.isClosed()) throw new Failure("cancelled", ""); }
            }
        } catch (java.net.SocketException e) { throw new Failure("cancelled", ""); }
        finally { cancel(); }
        if (back.containsKey("error") || back.get("code") == null) throw new Failure("access_denied".equals(back.get("error")) ? "cancelled" : "other", "sign-in: " + back.get("error"));

        synchronized (this) {
            try {
                JSONObject a = saved();
                String id = back.get("client_id"), known = a.optString("client_id", null);
                if (known != null && id != null && !known.equals(id)) throw new Failure("other", "client changed");
                if (id == null) id = known;
                if (id == null) throw new Failure("other", "no client");
                a.put("client_id", id);
                store(a); // before the exchange: a retry then does not register a second app
                Map<String, String> q = new HashMap<String, String>();
                q.put("grant_type", "authorization_code");
                q.put("client_id", id);
                q.put("code", back.get("code"));
                q.put("code_verifier", verifier);
                q.put("redirect_uri", redirect);
                q.put("resource", RESOURCE);
                JSONObject t = token(q);
                JSONObject who = verified(t.getString("id_token"), id);
                if (a.has("sub") && !a.getString("sub").equals(who.getString("sub"))) throw new Failure("other", "another account");
                if (!Arrays.asList(t.optString("scope", back.get("scope") == null ? "" : back.get("scope")).split(" ")).contains(PLAN)) throw new Failure("plan", "plan usage not granted");
                a.put("sub", who.getString("sub")).put("email", who.optString("email")).put("id_token", t.getString("id_token"));
                keep(a, t);
            } catch (JSONException e) { throw new Failure("other", "sign-in answer"); }
        }
    }

    private JSONObject verified(String jwt, String client) throws Failure {
        try {
            String[] p = jwt.split("\\.");
            JSONObject head = new JSONObject(text64(p[0])), body = new JSONObject(text64(p[1]));
            if (!"RS256".equals(head.getString("alg"))) throw new Failure("other", "alg");
            JSONArray keys = new JSONObject(call("GET", AUTH + "/.well-known/jwks.json", null, null, null)).getJSONArray("keys");
            boolean signed = false;
            for (int i = 0; i < keys.length() && !signed; i++) {
                JSONObject k = keys.getJSONObject(i);
                if (!"RSA".equals(k.optString("kty")) || !head.optString("kid").equals(k.optString("kid"))) continue;
                Signature s = Signature.getInstance("SHA256withRSA");
                s.initVerify(KeyFactory.getInstance("RSA").generatePublic(new RSAPublicKeySpec(new BigInteger(1, Base64.getUrlDecoder().decode(k.getString("n"))), new BigInteger(1, Base64.getUrlDecoder().decode(k.getString("e"))))));
                s.update((p[0] + "." + p[1]).getBytes(StandardCharsets.US_ASCII));
                signed = s.verify(Base64.getUrlDecoder().decode(p[2]));
            }
            Object aud = body.get("aud");
            boolean forUs = aud instanceof JSONArray ? ((JSONArray) aud).toString().contains("\"" + client + "\"") : client.equals(aud);
            if (!signed || !forUs || !ISSUER.equals(body.getString("iss")) || !nonce.equals(body.optString("nonce")) || body.getLong("exp") < System.currentTimeMillis() / 1000 - 300) throw new Failure("other", "id token");
            return body;
        } catch (Failure e) { throw e; }
        catch (Exception e) { throw new Failure("other", "id token"); }
    }

    // ---------- tokens ----------

    private JSONObject token(Map<String, String> q) throws Failure {
        try { return new JSONObject(call("POST", AUTH + "/api/accounts/oauth/token", "application/x-www-form-urlencoded", form(q).getBytes(StandardCharsets.UTF_8), null)); }
        catch (JSONException e) { throw new Failure("other", "token answer"); }
    }

    private void keep(JSONObject a, JSONObject t) throws JSONException, Failure {
        a.put("access_token", t.getString("access_token")).put("expires_at", System.currentTimeMillis() + t.optLong("expires_in", 3600) * 1000);
        if (t.has("refresh_token")) a.put("refresh_token", t.getString("refresh_token")); // each refresh replaces it
        store(a);
    }

    private synchronized String access(boolean renew) throws Failure {
        JSONObject a = saved();
        if (!a.has("refresh_token")) throw new Failure("signin", "");
        if (!renew && a.optLong("expires_at") > System.currentTimeMillis() + 60000) return a.optString("access_token");
        Map<String, String> q = new HashMap<String, String>();
        q.put("grant_type", "refresh_token");
        q.put("client_id", a.optString("client_id"));
        q.put("refresh_token", a.optString("refresh_token"));
        q.put("resource", RESOURCE);
        try { keep(a, token(q)); }
        catch (JSONException e) { throw new Failure("other", "refresh answer"); }
        catch (Failure e) {
            if (e.getMessage().matches(".*(invalid_grant|invalid_refresh_token|token_expired|refresh_token_\\w+).*")) {
                a.remove("access_token"); a.remove("refresh_token");
                store(a);
                throw new Failure("signin", e.getMessage());
            }
            throw e;
        }
        return a.optString("access_token");
    }

    /** Forgets the account here, and tells OpenAI. False when OpenAI could not be told. */
    synchronized boolean disconnect() {
        JSONObject a = saved();
        account.delete();
        if (!a.has("refresh_token")) return true;
        try {
            Map<String, String> q = new HashMap<String, String>();
            q.put("token", a.optString("refresh_token"));
            q.put("token_type_hint", "refresh_token");
            q.put("client_id", a.optString("client_id"));
            String where = new JSONObject(call("GET", AUTH + "/.well-known/openid-configuration", null, null, null)).getString("revocation_endpoint");
            call("POST", where, "application/x-www-form-urlencoded", form(q).getBytes(StandardCharsets.UTF_8), null);
            return true;
        } catch (Exception e) { return false; }
    }

    // ---------- reading ----------

    /** The whole answer to the instruction about these photos. */
    String read(String prompt, List<byte[]> photos) throws Failure {
        String bearer = access(false);
        try { return ask(bearer, prompt, photos); }
        catch (Failure e) {
            if (!e.getMessage().startsWith("401")) throw e;
            return ask(access(true), prompt, photos);
        }
    }

    private String ask(String bearer, String prompt, List<byte[]> photos) throws Failure {
        try {
            JSONArray content = new JSONArray().put(new JSONObject().put("type", "input_text").put("text", prompt));
            for (byte[] p : photos) content.put(new JSONObject().put("type", "input_image").put("detail", "high").put("image_url", "data:image/jpeg;base64," + Base64.getEncoder().encodeToString(p)));
            JSONObject body = new JSONObject().put("model", model(bearer)).put("store", false).put("stream", true)
                .put("input", new JSONArray().put(new JSONObject().put("role", "user").put("content", content)));
            return call("POST", API + "/responses", "application/json", body.toString().getBytes(StandardCharsets.UTF_8), bearer);
        } catch (JSONException e) { throw new Failure("other", "request"); }
    }

    /** The first model offered to this account that can see pictures. */
    private String model(String bearer) throws Failure {
        try {
            JSONArray all = new JSONObject(call("GET", API + "/models", null, null, bearer)).getJSONArray("models");
            for (int i = 0; i < all.length(); i++) {
                JSONObject m = all.getJSONObject(i);
                JSONArray in = m.optJSONArray("input_modalities");
                if ("list".equals(m.optString("visibility")) && (in == null || in.toString().contains("\"image\""))) return m.getString("slug");
            }
        } catch (JSONException e) { /* below */ }
        throw new Failure("plan", "no model");
    }

    // ---------- the network ----------

    /** The answer's body, or for a reading (a stream of events) the text in it. */
    private static String call(String method, String url, String type, byte[] body, String bearer) throws Failure {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod(method);
            c.setConnectTimeout(20000);
            c.setReadTimeout(120000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Accept", "application/json, text/event-stream");
            if (bearer != null) c.setRequestProperty("Authorization", "Bearer " + bearer);
            if (body != null) {
                c.setRequestProperty("Content-Type", type);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = c.getOutputStream()) { out.write(body); }
            }
            int status = c.getResponseCode();
            if (status / 100 != 2) throw refused(status, all(c.getErrorStream()));
            return url.endsWith("/responses") ? stream(c.getInputStream()) : all(c.getInputStream()); // the stream comes without a content type
        } catch (IOException e) { throw new Failure("net", String.valueOf(e.getMessage())); }
        finally { if (c != null) c.disconnect(); }
    }

    private static String stream(InputStream in) throws IOException, Failure {
        BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        StringBuilder text = new StringBuilder(), data = new StringBuilder();
        for (String line; (line = r.readLine()) != null; ) {
            if (line.startsWith("data:")) { data.append(line.substring(5).trim()); continue; }
            if (!line.isEmpty() || data.length() == 0) continue;
            JSONObject e;
            try { e = new JSONObject(data.toString()); } catch (JSONException x) { data.setLength(0); continue; }
            data.setLength(0);
            String type = e.optString("type");
            if (type.equals("response.output_text.delta")) text.append(e.optString("delta"));
            else if (type.equals("response.completed")) return text.length() > 0 ? text.toString() : whole(e);
            else if (type.equals("response.failed") || type.equals("response.incomplete") || type.equals("error")) throw refused(200, e.toString());
        }
        throw new IOException("stream ended early");
    }

    /** The text of the finished answer, should it not have come in pieces. */
    private static String whole(JSONObject done) {
        StringBuilder text = new StringBuilder();
        JSONObject r = done.optJSONObject("response");
        JSONArray out = r == null ? null : r.optJSONArray("output");
        for (int i = 0; out != null && i < out.length(); i++) {
            JSONArray parts = out.optJSONObject(i) == null ? null : out.optJSONObject(i).optJSONArray("content");
            for (int j = 0; parts != null && j < parts.length(); j++) if (parts.optJSONObject(j) != null) text.append(parts.optJSONObject(j).optString("text"));
        }
        return text.toString();
    }

    private static Failure refused(int status, String body) {
        String code = body.contains("usage_limit") ? "limit"
            : body.contains("user_not_eligible") || body.contains("scope_not_authorized") ? "plan"
            : status >= 500 || body.contains("unavailable") ? "net" : "other";
        return new Failure(code, status + " " + body.substring(0, Math.min(400, body.length())));
    }

    private static String all(InputStream in) throws IOException {
        if (in == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    // ---------- small things ----------

    private JSONObject saved() {
        try (InputStream in = new FileInputStream(account)) { return new JSONObject(all(in)); }
        catch (IOException | JSONException e) { return new JSONObject(); }
    }
    private void store(JSONObject a) throws Failure { write(account, a.toString()); }
    private static void write(File f, String text) throws Failure {
        File tmp = new File(f.getPath() + ".yeni");
        try (FileOutputStream out = new FileOutputStream(tmp)) { out.write(text.getBytes(StandardCharsets.UTF_8)); out.getFD().sync(); }
        catch (IOException e) { throw new Failure("other", "disk"); }
        if (!tmp.renameTo(f)) throw new Failure("other", "disk");
    }
    private String hostId() throws Failure {
        try (InputStream in = new FileInputStream(host)) { return all(in); } catch (IOException e) { /* first time */ }
        String id = "urn:uuid:" + UUID.randomUUID();
        write(host, id);
        return id;
    }
    private static String random() { byte[] b = new byte[32]; new SecureRandom().nextBytes(b); return url64(b); }
    private static String url64(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
    private static String text64(String s) { return new String(Base64.getUrlDecoder().decode(s), StandardCharsets.UTF_8); }
    private static byte[] sha256(String s) {
        try { return MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.US_ASCII)); } catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    private static String form(Map<String, String> q) {
        StringBuilder s = new StringBuilder();
        try { for (Map.Entry<String, String> e : q.entrySet()) s.append(s.length() > 0 ? "&" : "").append(e.getKey()).append('=').append(URLEncoder.encode(e.getValue(), "UTF-8").replace("+", "%20")); }
        catch (java.io.UnsupportedEncodingException e) { throw new IllegalStateException(e); }
        return s.toString();
    }
    private static Map<String, String> query(String s) {
        Map<String, String> q = new HashMap<String, String>();
        try { for (String p : s.split("&")) { int i = p.indexOf('='); if (i > 0) q.put(p.substring(0, i), URLDecoder.decode(p.substring(i + 1), "UTF-8")); } }
        catch (Exception e) { return new HashMap<String, String>(); }
        return q;
    }
}
