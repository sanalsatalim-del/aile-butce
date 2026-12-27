package com.ailebutce.telefon;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The automatic backup, made by the page (src/phone/auto-backup.ts) and written here off the main thread:
 * - one file a day in Downloads/Aile Butce Yedek, the last seven kept. They stay when the app is uninstalled;
 * - and, once the user has chosen one, a file elsewhere (Google Drive), for when the phone itself is gone.
 * Every file is read back and compared before it counts as a backup.
 */
final class Backup {
    static final String FOLDER = "Aile Butce Yedek";
    private static final int KEEP = 7;
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private static Runnable listener;

    static void listen(Runnable r) { listener = r; }
    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("yedek", Context.MODE_PRIVATE); }
    private static void changed() { new Handler(Looper.getMainLooper()).post(new Runnable() { @Override public void run() { if (listener != null) listener.run(); } }); }

    /** at: when it last worked (0 never). failed: the last try did not. place: '' none, 'drive', 'other'. */
    static String status(Context c) {
        SharedPreferences p = prefs(c);
        String far = p.getString("far", "");
        try {
            return new JSONObject().put("at", p.getLong("at", 0)).put("failed", p.getBoolean("failed", false))
                .put("place", far.isEmpty() ? "" : far.startsWith("content://com.google.android.apps.docs") ? "drive" : "other")
                .put("farName", p.getString("farName", "")).put("farAt", p.getLong("farAt", 0)).put("farFailed", p.getBoolean("farFailed", false)).toString();
        } catch (JSONException e) { return "{}"; }
    }

    static void write(final Context c, final String day, String json) {
        final byte[] data = json.getBytes(StandardCharsets.UTF_8);
        worker.execute(new Runnable() { @Override public void run() {
            SharedPreferences p = prefs(c);
            try { daily(c, day, data); p.edit().putLong("at", System.currentTimeMillis()).putBoolean("failed", false).commit(); }
            catch (Exception | OutOfMemoryError e) { android.util.Log.w("AileButce", "backup: " + e); p.edit().putBoolean("failed", true).commit(); }
            String far = p.getString("far", "");
            if (!far.isEmpty()) {
                try { put(c.getContentResolver(), Uri.parse(far), data); p.edit().putLong("farAt", System.currentTimeMillis()).putBoolean("farFailed", false).commit(); }
                catch (Exception | OutOfMemoryError e) { android.util.Log.w("AileButce", "far backup: " + e); p.edit().putBoolean("farFailed", true).commit(); }
            }
            changed();
        } });
    }

    private static void daily(Context c, String day, byte[] data) throws IOException, JSONException {
        String name = "aile-butce-yedek-" + day + ".json";
        if (Build.VERSION.SDK_INT < 29) { // Android 8–9: the app's own folder on shared storage, no permission needed; goes with the app
            File dir = new File(c.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), FOLDER);
            dir.mkdirs();
            File f = new File(dir, name), tmp = new File(dir, name + ".yeni");
            try (OutputStream out = new FileOutputStream(tmp)) { out.write(data); }
            try (InputStream in = new FileInputStream(tmp)) { same(in, data); }
            if (!tmp.renameTo(f)) throw new IOException("rename");
            File[] all = dir.listFiles();
            if (all != null) { Arrays.sort(all); for (int i = 0; i < all.length - KEEP; i++) all[i].delete(); }
            return;
        }
        ContentResolver r = c.getContentResolver();
        SharedPreferences p = prefs(c);
        JSONArray days = new JSONArray(p.getString("days", "[]"));
        JSONObject last = days.length() == 0 ? null : days.getJSONObject(days.length() - 1);
        Uri old = last != null && last.getString("day").equals(day) ? Uri.parse(last.getString("uri")) : null;
        // a new file first, and only then the older one of the same day away: there is a whole file at every moment
        ContentValues v = new ContentValues();
        v.put(MediaStore.Downloads.DISPLAY_NAME, name);
        v.put(MediaStore.Downloads.MIME_TYPE, "application/json");
        v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
        v.put(MediaStore.Downloads.IS_PENDING, 1);
        Uri u = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (u == null) throw new IOException("insert");
        try { put(r, u, data); }
        catch (IOException | RuntimeException e) { r.delete(u, null, null); throw e; }
        if (old != null) { drop(r, old); days.remove(days.length() - 1); }
        v.clear();
        v.put(MediaStore.Downloads.IS_PENDING, 0);
        v.put(MediaStore.Downloads.DISPLAY_NAME, name);
        r.update(u, v, null, null);
        days.put(new JSONObject().put("day", day).put("uri", u.toString()));
        while (days.length() > KEEP) { drop(r, Uri.parse(days.getJSONObject(0).getString("uri"))); days.remove(0); }
        p.edit().putString("days", days.toString()).commit();
    }

    private static void drop(ContentResolver r, Uri u) { try { r.delete(u, null, null); } catch (RuntimeException e) { /* the user removed it already */ } }

    private static void put(ContentResolver r, Uri u, byte[] data) throws IOException {
        try (OutputStream out = r.openOutputStream(u, "wt")) { if (out == null) throw new IOException("closed"); out.write(data); }
        try (InputStream in = r.openInputStream(u)) { same(in, data); }
    }
    private static void same(InputStream in, byte[] data) throws IOException {
        if (in == null || !Arrays.equals(data, MainActivity.bytes(in, data.length + 1))) throw new IOException("read back differs");
    }

    static Intent choose() {
        return new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE, "aile-butce-yedek.json");
    }
    static boolean chosen(Context c, Uri u) {
        try { c.getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
        catch (SecurityException e) { return false; } // this place gives access only once: no good for an automatic backup
        String name = "";
        try (Cursor q = c.getContentResolver().query(u, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) { if (q != null && q.moveToFirst()) name = q.getString(0); } catch (RuntimeException e) { /* no name */ }
        if (!u.toString().equals(prefs(c).getString("far", ""))) release(c); // the same file chosen again keeps its access
        prefs(c).edit().putString("far", u.toString()).putString("farName", name == null ? "" : name).putLong("farAt", 0).putBoolean("farFailed", false).commit();
        return true;
    }
    static void stopFar(Context c) { release(c); prefs(c).edit().remove("far").remove("farName").remove("farAt").remove("farFailed").commit(); changed(); }
    private static void release(Context c) {
        String far = prefs(c).getString("far", "");
        if (!far.isEmpty()) try { c.getContentResolver().releasePersistableUriPermission(Uri.parse(far), Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (SecurityException e) { /* already gone */ }
    }

    /** All records are being deleted: the backups made so far stay as they are and are not written over any more. */
    static void forget(final Context c) { worker.execute(new Runnable() { @Override public void run() { release(c); prefs(c).edit().clear().commit(); } }); }
}
