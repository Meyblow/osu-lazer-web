using System;
using System.IO;
using System.Text;
using System.Text.Json;
using osu.Framework.Platform;

internal static class BrowserFileSnapshot
{
    internal const int MaximumFileSize = 2 * 1024 * 1024;
    private const int max_total_size = 8 * 1024 * 1024;
    private const int max_files = 256;

    public static void Restore(Storage store, string snapshot)
    {
        if (snapshot.Length == 0) return;
        if (snapshot.Length > max_total_size * 2) throw new InvalidDataException("Browser snapshot is too large.");
        using var doc = JsonDocument.Parse(snapshot);
        int total = 0, count = 0;
        foreach (var record in doc.RootElement.EnumerateObject())
        {
            byte[] data = record.Value.GetBytesFromBase64();
            total += data.Length;
            if (++count > max_files || total > max_total_size) throw new InvalidDataException("Too much saved data.");
            Write(store, record.Name, data);
        }
    }

    public static string Capture(Storage store, string? pendingName = null, byte[]? pendingData = null)
    {
        if (pendingName != null)
        {
            ValidateName(pendingName);
            ArgumentNullException.ThrowIfNull(pendingData);
            if (pendingData.Length > MaximumFileSize) throw new InvalidDataException("File exceeds the browser storage limit.");
        }
        string root = store.GetFullPath(string.Empty);
        using var output = new MemoryStream();
        using var writer = new Utf8JsonWriter(output);
        writer.WriteStartObject();
        int total = 0, count = 0;
        foreach (string file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
        {
            var relative = Path.GetRelativePath(root, file);
            ValidateName(relative);
            if (relative == pendingName) continue;
            long length = new FileInfo(file).Length;
            if (length > MaximumFileSize || ++count > max_files || total + length > max_total_size)
                throw new InvalidDataException("Saved files exceed the browser snapshot limit.");

            writer.WriteBase64String(relative, File.ReadAllBytes(file));
            total += (int)length;
        }
        if (pendingName != null && pendingData != null)
        {
            if (++count > max_files || total + pendingData.Length > max_total_size)
                throw new InvalidDataException("Saved files exceed the browser snapshot limit.");
            writer.WriteBase64String(pendingName, pendingData);
        }
        writer.WriteEndObject();
        writer.Flush();
        return Encoding.UTF8.GetString(output.ToArray());
    }

    public static void Write(Storage store, string name, byte[] bytes)
    {
        ValidateName(name);
        if (bytes.Length > MaximumFileSize) throw new InvalidDataException("File exceeds the browser storage limit.");
        using var stream = store.CreateFileSafely(name);
        stream.Write(bytes);
    }

    private static void ValidateName(string name)
    {
        if (name.Length is 0 or > 240 || name.Contains('\\') || name.Contains(':') || name.Contains('\0'))
            throw new InvalidDataException("Invalid relative file name.");
        foreach (var part in name.Split('/'))
            if (part is "" or "." or "..") throw new InvalidDataException("Invalid relative file name.");
    }
}