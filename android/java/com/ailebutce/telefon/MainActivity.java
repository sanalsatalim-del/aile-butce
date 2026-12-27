package com.ailebutce.telefon;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;

/**
 * Aile Bütçe without a server: shows the web app packed in assets/www and gives it what a browser can't
 * (src/phone/native.ts): its records in a private file, camera → ChatGPT in one step, the copied answer, downloads.
 */
public class MainActivity extends Activity {
    /** Reserved by Google for content packed in an app; never reaches the network. */
    private static final String HOST = "appassets.androidplatform.net", HOME = "https://" + HOST + "/";
    private static final String RATES_HOST = "api.frankfurter.dev";
    private static final String CHATGPT = "com.openai.chatgpt";
    private static final int CAMERA = 1, GALLERY = 2, FILE = 3, NOTIFY = 4, BACKUP = 6;
    private static final String ANSWER = "cevap"; // notification channel, and the mark on the intent of its tap

    static boolean front;
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String prompt = "", shared = "";
    private boolean sent, away, gallery; // sent: the photo went to ChatGPT; away: and this app has left the front since

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) { prompt = state.getString("prompt", ""); sent = away = state.getBoolean("sent"); } // Android may close the app while the camera or ChatGPT is open
        web = new WebView(this);
        setContentView(web, new ViewGroup.LayoutParams(-1, -1));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "AileTelefon");
        web.setWebViewClient(new Client());
        Reader.listen(new Runnable() { @Override public void run() { js("window.dispatchEvent(new Event('ai-state'))"); } });
        web.setWebChromeClient(new Chrome());
        Backup.listen(new Runnable() { @Override public void run() { js("window.dispatchEvent(new Event('backup-state'))"); } });
        boolean fresh = state == null && take(getIntent()) || getIntent().hasExtra(ANSWER) || sent;
        web.loadUrl(HOME + (fresh || state != null && !prompt.isEmpty() ? "#/belgeler" : ""));
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); out.putString("prompt", prompt); out.putBoolean("sent", sent); }
    @Override protected void onResume() { super.onResume(); front = true; web.onResume(); }
    @Override protected void onPause() { front = false; away = sent; web.onPause(); super.onPause(); }
    @Override protected void onDestroy() { Reader.listen(null); Backup.listen(null); web.destroy(); super.onDestroy(); }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (i.hasExtra(ANSWER)) js("location.hash='/belgeler'"); // the page reads the clipboard when the window gets the focus
        if (take(i)) js("location.hash='/belgeler';setTimeout(function(){window.dispatchEvent(new Event('app-shared'))},100)");
    }

    /** The clipboard may be read only while the app is in front: the page looks at it on this event. */
    @Override public void onWindowFocusChanged(boolean has) {
        super.onWindowFocusChanged(has);
        if (has && away) { sent = away = false; }
        if (has && !sent) ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(NOTIFY);
        if (has) { web.requestFocus(); js("setTimeout(function(){window.dispatchEvent(new Event('focus'))},200)"); }
    }

    /** Back closes the open sheet, then returns to the first screen, then leaves the app. */
    @Override public void onBackPressed() {
        web.evaluateJavascript("(function(){var d=[].slice.call(document.querySelectorAll('dialog[open]')).pop();if(d){d.close();return 1}"
            + "if(location.hash&&location.hash!=='#/'){location.hash='/';return 1}return 0})()", new ValueCallback<String>() {
            @Override public void onReceiveValue(String v) { if (!"1".equals(v)) moveTaskToBack(true); }
        });
    }

    private void js(String code) { web.evaluateJavascript(code, null); }
    private void say(final String text) {
        runOnUiThread(new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show(); } });
    }

    /** Text or a small file shared from another app. */
    private boolean take(Intent i) {
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction())) return false;
        String text = i.getStringExtra(Intent.EXTRA_TEXT);
        Uri file = i.getParcelableExtra(Intent.EXTRA_STREAM);
        if (text == null && file != null && "content".equals(file.getScheme())) {
            try (InputStream in = getContentResolver().openInputStream(file)) { text = new String(bytes(in, 1000000), StandardCharsets.UTF_8); }
            catch (Exception e) { say("Paylaşılan dosya okunamadı."); }
        }
        if (text == null || text.isEmpty()) return false;
        synchronized (this) { shared = text; }
        return true;
    }

    static byte[] bytes(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        for (int n; (n = in.read(b)) > 0; ) { out.write(b, 0, n); if (out.size() > max) throw new IOException("too large"); }
        return out.toByteArray();
    }

    // ---------- receipt: camera or gallery → ChatGPT ----------

    /** The way back from the ChatGPT app is a notification: Android asks for that the first time, and the receipt goes on whatever the answer is. */
    private void askThenStart(String text, boolean fromGallery) {
        prompt = text;
        gallery = fromGallery;
        if (!Reader.chat(this).connected() && Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] {"android.permission.POST_NOTIFICATIONS"}, NOTIFY);
        else startReceipt();
    }

    @Override public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        if (request == NOTIFY && !prompt.isEmpty()) startReceipt();
    }

    private void startReceipt() {
        try {
            if (gallery) { startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), GALLERY); return; }
            PhotoProvider.file(this, PhotoProvider.RAW).delete();
            Uri out = PhotoProvider.uri(PhotoProvider.RAW);
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, out)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            i.setClipData(ClipData.newRawUri("", out));
            startActivityForResult(i, CAMERA);
        } catch (ActivityNotFoundException e) { say(gallery ? "Galeri açılamadı." : "Kamera açılamadı."); }
    }

    @Override protected void onActivityResult(int request, int result, final Intent data) {
        if (request == FILE) {
            if (fileCallback != null) fileCallback.onReceiveValue(result == RESULT_OK && data != null && data.getData() != null ? new Uri[] {data.getData()} : null);
            fileCallback = null;
            return;
        }
        if (result != RESULT_OK) return;
        if (request == BACKUP) {
            if (data == null || data.getData() == null) return;
            if (Backup.chosen(this, data.getData())) js("window.dispatchEvent(new Event('backup-now'))");
            else say("Bu yer otomatik yedeğe izin vermiyor. Başka bir yer seçin.");
            return;
        }
        final ArrayList<Uri> photos = new ArrayList<Uri>();
        if (request == CAMERA) photos.add(PhotoProvider.uri(PhotoProvider.RAW));
        else if (data != null && data.getClipData() != null) for (int i = 0; i < data.getClipData().getItemCount(); i++) photos.add(data.getClipData().getItemAt(i).getUri());
        else if (data != null && data.getData() != null) photos.add(data.getData());
        if (photos.isEmpty()) return;
        if (photos.size() > PhotoProvider.MOST) {
            photos.subList(PhotoProvider.MOST, photos.size()).clear();
            say("Bir seferde en çok " + PhotoProvider.MOST + " fotoğraf gönderilir. Kalanları sonra seçin.");
        }
        new Thread(new Runnable() { @Override public void run() {
            try { for (int i = 0; i < photos.size(); i++) shrink(photos.get(i), PhotoProvider.ready(i)); }
            catch (Exception | OutOfMemoryError e) { say("Fotoğraf işlenemedi. Yeniden çekin."); return; }
            finally { PhotoProvider.file(MainActivity.this, PhotoProvider.RAW).delete(); }
            runOnUiThread(new Runnable() { @Override public void run() {
                if (!Reader.chat(MainActivity.this).connected()) { openChatGpt(photos.size()); return; }
                Reader.read(getApplicationContext(), prompt, photos.size()); // the user stays here
                prompt = "";
            } });
        } }).start();
    }

    /** At most 2400 px on the long side, upright; the new file also drops the photo's location data. */
    private void shrink(Uri from, String to) throws IOException {
        byte[] raw;
        try (InputStream in = getContentResolver().openInputStream(from)) { raw = bytes(in, 60000000); }
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(raw, 0, raw.length, o);
        int side = Math.max(o.outWidth, o.outHeight);
        if (side <= 0) throw new IOException("not an image");
        o.inJustDecodeBounds = false;
        o.inSampleSize = 1;
        while (side / (o.inSampleSize * 2) >= 2400) o.inSampleSize *= 2;
        Bitmap b = BitmapFactory.decodeByteArray(raw, 0, raw.length, o);
        if (b == null) throw new IOException("not an image");
        int turn = new ExifInterface(new ByteArrayInputStream(raw)).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1);
        Matrix m = new Matrix();
        float scale = Math.min(1f, 2400f / Math.max(b.getWidth(), b.getHeight()));
        m.postScale(scale, scale);
        m.postRotate(turn == ExifInterface.ORIENTATION_ROTATE_90 ? 90 : turn == ExifInterface.ORIENTATION_ROTATE_180 ? 180 : turn == ExifInterface.ORIENTATION_ROTATE_270 ? 270 : 0);
        b = Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
        try (OutputStream out = new FileOutputStream(PhotoProvider.file(this, to))) {
            if (!b.compress(Bitmap.CompressFormat.JPEG, 88, out)) throw new IOException("jpeg");
        }
    }

    private void openChatGpt(int count) {
        copyText(prompt); // if ChatGPT takes only the photo, the instruction can be pasted there
        ArrayList<Uri> photos = new ArrayList<Uri>();
        for (int n = 0; n < count; n++) photos.add(PhotoProvider.uri(PhotoProvider.ready(n)));
        Intent i = new Intent(count > 1 ? Intent.ACTION_SEND_MULTIPLE : Intent.ACTION_SEND).setType("image/jpeg").putExtra(Intent.EXTRA_TEXT, prompt)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK); // its own window: else choosing Aile Bütçe among the recent apps shows ChatGPT again
        if (count > 1) i.putParcelableArrayListExtra(Intent.EXTRA_STREAM, photos); else i.putExtra(Intent.EXTRA_STREAM, photos.get(0));
        ClipData lent = ClipData.newRawUri("", photos.get(0)); // the permission to read goes with these
        for (int n = 1; n < count; n++) lent.addItem(new ClipData.Item(photos.get(n)));
        i.setClipData(lent);
        try { startActivity(new Intent(i).setPackage(CHATGPT)); }
        catch (ActivityNotFoundException e) { say("ChatGPT uygulaması bulunamadı. Listeden seçin."); startActivity(Intent.createChooser(i, null)); }
        sent = true;
        showWayBack();
        say("Gönderin. Cevabı kopyalayınca üstteki Aile Bütçe bildirimine dokunun.");
        prompt = "";
    }

    /**
     * The app can't know that the answer was copied: this notification is then the way
     * back in one tap. It goes when the app is in front again, or after the page stops waiting.
     */
    private void showWayBack() {
        notifyBack(this, "Cevabı kopyaladınız mı?", "Buraya dokunun, fişiniz açılsın.");
    }

    /** A notification whose tap opens this app on Belgeler. */
    static void notifyBack(Context c, String title, String text) {
        NotificationManager m = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(ANSWER, "Fiş cevabı", NotificationManager.IMPORTANCE_HIGH);
        ch.setSound(null, null);
        m.createNotificationChannel(ch);
        m.notify(NOTIFY, new Notification.Builder(c, ANSWER).setSmallIcon(R.drawable.bildirim).setColor(0xff2559e6)
            .setContentTitle(title).setContentText(text)
            .setContentIntent(PendingIntent.getActivity(c, 0, answer(c), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
            .setAutoCancel(true).setTimeoutAfter(30 * 60000).build());
    }

    /** Opens this app on Belgeler, where the page reads the clipboard. */
    static Intent answer(Context c) { return new Intent(c, MainActivity.class).putExtra(ANSWER, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); }

    private void copyText(String text) { ((ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Aile Bütçe", text)); }

    // ---------- what the page may call (src/phone/native.ts) ----------

    private class Bridge {
        private final File now = new File(getFilesDir(), "kayitlar.json"), before = new File(getFilesDir(), "kayitlar.onceki.json"), tmp = new File(getFilesDir(), "kayitlar.yeni");

        @JavascriptInterface public synchronized String load(boolean previous) throws IOException {
            File f = previous || !now.exists() ? before : now; // now is missing only if the phone died between the two renames
            if (!f.exists()) return "";
            try (InputStream in = new FileInputStream(f)) { return new String(bytes(in, Integer.MAX_VALUE - 100), StandardCharsets.UTF_8); }
        }

        private boolean whole(File f) {
            try (java.io.RandomAccessFile r = new java.io.RandomAccessFile(f, "r")) {
                if (r.length() < 2 || r.read() != '{') return false;
                r.seek(r.length() - 1);
                return r.read() == '}';
            } catch (IOException e) { return false; }
        }

        /** Written beside the old file and only then put in its place, so a crash leaves one whole file. */
        @JavascriptInterface public synchronized boolean save(String json) {
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(json.getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            } catch (IOException e) { tmp.delete(); return false; }
            if (whole(now) && !now.renameTo(before)) return false; // an empty or cut-off file must not take the good one's place
            return tmp.renameTo(now);
        }

        @JavascriptInterface public void receipt(final String text, final boolean gallery) {
            runOnUiThread(new Runnable() { @Override public void run() { askThenStart(text, gallery); } });
        }

        // ChatGPT connected to the user's plan (Reader): the page sees the state and the answer, never the tokens
        @JavascriptInterface public String ai() { return Reader.status(MainActivity.this); }
        @JavascriptInterface public String aiAnswer() { return Reader.take(MainActivity.this); }
        @JavascriptInterface public void aiConnect() { runOnUiThread(new Runnable() { @Override public void run() { Reader.signIn(MainActivity.this); } }); }
        @JavascriptInterface public void aiDisconnect() { Reader.signOut(getApplicationContext()); }
        @JavascriptInterface public void aiAgain() { runOnUiThread(new Runnable() { @Override public void run() { Reader.again(getApplicationContext()); } }); }
        @JavascriptInterface public void aiDone() { Reader.done(getApplicationContext()); }
        /** The same photos in the ChatGPT app, when reading here does not work. */
        @JavascriptInterface public void aiInApp() {
            runOnUiThread(new Runnable() { @Override public void run() { int n = Reader.waiting(); if (n > 0) { prompt = Reader.prompt(); openChatGpt(n); } } });
        }

        @JavascriptInterface public String clipboard() {
            ClipData c = ((ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE)).getPrimaryClip();
            CharSequence t = c == null || c.getItemCount() == 0 ? null : c.getItemAt(0).coerceToText(MainActivity.this);
            return t == null ? "" : t.toString();
        }

        @JavascriptInterface public void copy(String text) { copyText(text); }

        @JavascriptInterface public String shared() { synchronized (MainActivity.this) { String s = shared; shared = ""; return s; } }

        @JavascriptInterface public boolean download(String name, String type, String base64) {
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    v.put(MediaStore.Downloads.MIME_TYPE, type);
                    v.put(MediaStore.Downloads.IS_PENDING, 1);
                    Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (u == null) return false;
                    try (OutputStream out = getContentResolver().openOutputStream(u)) { out.write(data); }
                    catch (IOException e) { getContentResolver().delete(u, null, null); return false; }
                    v.clear();
                    v.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(u, v, null, null);
                } else { // Android 8–9: the app's own folder on shared storage, no permission needed
                    try (OutputStream out = new FileOutputStream(new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name))) { out.write(data); }
                }
            } catch (Exception e) { return false; }
            say("İndirilenler klasörüne kaydedildi: " + name);
            return true;
        }

        // the automatic backup (Backup.java, src/phone/auto-backup.ts)
        @JavascriptInterface public void backup(String day, String json) { if (day.matches("\\d{4}-\\d\\d-\\d\\d")) Backup.write(getApplicationContext(), day, json); }
        @JavascriptInterface public String backupStatus() { return Backup.status(MainActivity.this); }
        @JavascriptInterface public void backupElsewhere() {
            runOnUiThread(new Runnable() { @Override public void run() {
                try { startActivityForResult(Backup.choose(), BACKUP); } catch (ActivityNotFoundException e) { say("Bu telefonda dosya seçme ekranı açılamadı."); }
            } });
        }
        @JavascriptInterface public void backupElsewhereOff() { Backup.stopFar(getApplicationContext()); }
        @JavascriptInterface public void backupForget() { Backup.forget(getApplicationContext()); }

        @JavascriptInterface public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
        }
    }

    private class Client extends WebViewClient {
        private WebResourceResponse none(int code, String why) { return new WebResourceResponse("text/plain", "utf-8", code, why, null, new ByteArrayInputStream(new byte[0])); }

        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (RATES_HOST.equals(u.getHost()) && "https".equals(u.getScheme())) return null; // today's exchange rate, sends nothing of the user's
            if (!HOST.equals(u.getHost())) return "blob".equals(u.getScheme()) || "data".equals(u.getScheme()) ? null : none(403, "Blocked");
            String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
            try { return new WebResourceResponse(type(path), "utf-8", getAssets().open("www" + path)); }
            catch (IOException e) { return none(404, "Not found"); }
        }

        private String type(String p) {
            return p.endsWith(".html") ? "text/html" : p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : p.endsWith(".svg") ? "image/svg+xml"
                : p.endsWith(".png") ? "image/png" : p.endsWith(".woff2") ? "font/woff2" : p.endsWith(".woff") ? "font/woff" : p.endsWith(".webmanifest") ? "application/manifest+json" : "application/octet-stream";
        }

        /** Links to other sites open in the browser; only the packed app runs here, beside the bridge. */
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (HOST.equals(u.getHost())) return false;
            if ("https".equals(u.getScheme())) try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { /* no browser */ }
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = cb;
            // every file type: phones label a .json or .csv backup differently, the page checks the content
            try { startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), FILE); return true; }
            catch (ActivityNotFoundException e) { fileCallback = null; return false; }
        }

        @Override public boolean onJsConfirm(WebView v, String url, String text, final JsResult r) {
            new AlertDialog.Builder(MainActivity.this).setMessage(text)
                .setPositiveButton("Evet", new DialogInterface.OnClickListener() { @Override public void onClick(DialogInterface d, int w) { r.confirm(); } })
                .setNegativeButton("Vazgeç", new DialogInterface.OnClickListener() { @Override public void onClick(DialogInterface d, int w) { r.cancel(); } })
                .setOnCancelListener(new DialogInterface.OnCancelListener() { @Override public void onCancel(DialogInterface d) { r.cancel(); } })
                .show();
            return true;
        }
    }
}
