package com.ailebutce.telefon;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Signs in to ChatGPT and reads receipts with it (ChatGpt.java) while the user stays where they are. A service, because
 * Android may freeze an app that is not in front: during sign-in the browser is, and the user may leave while reading.
 */
public class Reader extends Service {
    private static final int ID = 5;
    private static final String CHANNEL = "arkada";
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static ChatGpt chat;
    private static Runnable listener;
    private static String state = "idle", error = "", prompt = "";
    private static int count;
    private static Reader self;

    static ChatGpt chat(Context c) { if (chat == null) chat = new ChatGpt(c.getApplicationContext().getFilesDir()); return chat; }
    /** Runs on the main thread whenever status() changes. */
    static void listen(Runnable r) { listener = r; }
    private static File answer(Context c) { return new File(c.getFilesDir(), "okunan-fis.txt"); }

    static String status(Context c) {
        try {
            return new JSONObject().put("connected", chat(c).connected()).put("email", chat(c).email()).put("state", state).put("error", error)
                .put("photos", count).put("answer", answer(c).exists()).toString();
        } catch (JSONException e) { return "{}"; }
    }
    /** Handed out once; kept on the phone until then, even if Android closes the app. */
    static synchronized String take(Context c) {
        File f = answer(c);
        try (InputStream in = new FileInputStream(f)) { return new String(MainActivity.bytes(in, 5000000), StandardCharsets.UTF_8); }
        catch (IOException e) { return ""; }
        finally { f.delete(); }
    }

    private static void set(String s, String e) {
        state = s; error = e;
        main.post(new Runnable() { @Override public void run() { if (listener != null) listener.run(); } });
    }

    static void signIn(final MainActivity a) {
        if (state.equals("reading")) return;
        final ChatGpt g = chat(a);
        final String url;
        try { url = g.begin(); } catch (ChatGpt.Failure e) { set("idle", e.code); return; }
        set("signing", "");
        hold(a, "ChatGPT’ye bağlanılıyor");
        new Thread(new Runnable() { @Override public void run() {
            try {
                g.finish("<!doctype html><html lang=tr><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Aile Bütçe</title>"
                    + "<body style='font:18px sans-serif;text-align:center;padding:48px 24px'><p>Aile Bütçe’ye dönün.</p>"
                    + "<p><a style='display:inline-block;padding:16px 28px;border-radius:28px;background:#2559e6;color:#fff;text-decoration:none' href='intent://baglandi#Intent;scheme=ailebutce;package=com.ailebutce.telefon;end'>Aile Bütçe’yi aç</a></p>");
                set("idle", "");
            } catch (ChatGpt.Failure e) { log(e); set("idle", "cancelled".equals(e.code) ? "" : e.code); }
            release();
        } }).start();
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
        catch (ActivityNotFoundException e) { g.cancel(); }
    }

    static void signOut(final Context c) {
        chat(c).cancel();
        new Thread(new Runnable() { @Override public void run() { boolean told = chat(c).disconnect(); set("idle", told ? "" : "revoke"); } }).start();
    }

    static void read(final Context c, String text, int photos) { prompt = text; count = photos; again(c); }

    static void again(final Context c) {
        if (state.equals("reading") || count == 0) return;
        final String text = prompt;
        final int n = count;
        set("reading", "");
        hold(c, "Fişiniz okunuyor");
        new Thread(new Runnable() { @Override public void run() {
            try {
                ArrayList<byte[]> photos = new ArrayList<byte[]>();
                for (int i = 0; i < n; i++) try (InputStream in = new FileInputStream(PhotoProvider.file(c, PhotoProvider.ready(i)))) { photos.add(MainActivity.bytes(in, 20000000)); }
                String got = chat(c).read(text, photos);
                synchronized (Reader.class) { try (FileOutputStream out = new FileOutputStream(answer(c))) { out.write(got.getBytes(StandardCharsets.UTF_8)); } }
                set("idle", "");
                if (!MainActivity.front) MainActivity.notifyBack(c, "Fişiniz okundu", "Onaylamak için dokunun.");
            }
            catch (ChatGpt.Failure e) { log(e); set("idle", e.code); }
            catch (IOException | OutOfMemoryError e) { set("idle", "other"); }
            release();
        } }).start();
    }

    /** The page could use the answer: the photos are not needed any more. */
    static void done(Context c) {
        for (int i = 0; i < count; i++) PhotoProvider.file(c, PhotoProvider.ready(i)).delete();
        count = 0;
    }

    /** The same photos in the ChatGPT app instead: how many there are, 0 when they are gone. */
    static int waiting() { return state.equals("reading") ? 0 : count; }
    static String prompt() { return prompt; }

    private static void log(ChatGpt.Failure e) { android.util.Log.w("AileButce", e.code + ": " + e.getMessage()); }

    // ---------- the service itself ----------

    private static void hold(Context c, String text) {
        try { c.startForegroundService(new Intent(c, Reader.class).putExtra("text", text)); } catch (RuntimeException e) { /* works on without it while the app is in front */ }
    }
    /** Not stopService: Android ends the app if a service is stopped before it could show its notification. */
    private static void release() { main.post(new Runnable() { @Override public void run() { if (self != null) self.stopSelf(); } }); }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Arkada çalışırken", NotificationManager.IMPORTANCE_LOW);
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(ch);
        startForeground(ID, new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.bildirim).setColor(0xff2559e6)
            .setContentTitle(i == null ? "Aile Bütçe" : i.getStringExtra("text")).build());
        self = this;
        if (state.equals("idle")) stopSelf(); // finished before the service came up
        return START_NOT_STICKY;
    }
    @Override public void onDestroy() { self = null; super.onDestroy(); }
    @Override public IBinder onBind(Intent i) { return null; }
}
