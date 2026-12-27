package com.ailebutce.telefon;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** Lends the receipt photo to the camera (to write) and to ChatGPT (to read), only through a granted address. */
public class PhotoProvider extends ContentProvider {
    static final String RAW = "foto.jpg";
    static final int MOST = 5; // photos in one go

    static String ready(int i) { return "fis-" + i + ".jpg"; }

    static File file(Context c, String name) {
        File dir = new File(c.getCacheDir(), "fis");
        dir.mkdirs();
        return new File(dir, name);
    }

    static Uri uri(String name) { return Uri.parse("content://com.ailebutce.telefon.foto/" + name); }

    private File file(Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        if (name == null || !RAW.equals(name) && !name.matches("fis-[0-4]\\.jpg")) throw new FileNotFoundException();
        return file(getContext(), name);
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Cursor query(Uri uri, String[] columns, String where, String[] args, String order) {
        String[] cols = columns != null ? columns : new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = uri.getLastPathSegment();
            else if (OpenableColumns.SIZE.equals(cols[i])) try { row[i] = file(uri).length(); } catch (FileNotFoundException e) { row[i] = null; }
        }
        MatrixCursor c = new MatrixCursor(cols, 1);
        c.addRow(row);
        return c;
    }
    @Override public Uri insert(Uri uri, ContentValues v) { return null; }
    @Override public int delete(Uri uri, String w, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String w, String[] a) { return 0; }
}
