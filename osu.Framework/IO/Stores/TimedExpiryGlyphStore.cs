// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#nullable disable

using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using osu.Framework.Allocation;
using osu.Framework.Graphics.Textures;
using SharpFNT;

namespace osu.Framework.IO.Stores
{
    /// <summary>
    /// A glyph store which caches font sprite sheets in memory temporary, to allow for more efficient retrieval.
    /// </summary>
    /// <remarks>
    /// This store has a higher memory overhead than <see cref="RawCachingGlyphStore"/>, but better performance and zero disk footprint.
    /// </remarks>
    public class TimedExpiryGlyphStore : GlyphStore
    {
        private readonly TimedExpiryCache<int, TextureUpload> texturePages = new TimedExpiryCache<int, TextureUpload>();

        public TimedExpiryGlyphStore(ResourceStore<byte[]> store, string assetName = null)
            : base(store, assetName)
        {
        }

        private readonly bool builtInStockResultsIcons;
        private bool? stockFontMatches;
        private readonly int pageRetentionMode;
        private readonly BrowserRetainedGlyphPages retainedPages;
        private bool? retainPage5;
        private bool? retainPage7;

        internal TimedExpiryGlyphStore(ResourceStore<byte[]> store, string assetName, bool builtInStockResultsIcons)
            : this(store, assetName)
        {
            this.builtInStockResultsIcons = builtInStockResultsIcons;
            if (builtInStockResultsIcons && OperatingSystem.IsBrowser())
            {
                pageRetentionMode = Interlocked.Exchange(ref pendingPageRetentionMode, 0);
                // Ordinary built-in browser pages retain only after exact admission.
                // Keep the earlier per-glyph experiment independent of page retention.
                if (pageRetentionMode is 2 or 3 || (pageRetentionMode == 0 && browserFixtureSongSelectCropMode == 0))
                    retainedPages = new BrowserRetainedGlyphPages(trace: pageRetentionMode != 0);
            }
        }

        // 0 = ordinary crop, 1 = measured original, 2 = measured crop, 3 = verify exact live RGBA, 4 = forced fingerprint rejection.
        // The browser fixture configures one variant before the game and any font cache exist.
        public static void ConfigureBrowserFixtureCrop(int mode)
        {
            if (!OperatingSystem.IsBrowser() || mode is < 1 or > 4)
                throw new InvalidOperationException("The font crop is a browser fixture only.");
            browserFixtureCropMode = mode;
        }

        public static void ConfigureBrowserFixtureSongSelectCrop(int mode)
        {
            if (!OperatingSystem.IsBrowser() || mode is < 1 or > 3)
                throw new InvalidOperationException("The Song Select font crop is a browser fixture only.");
            browserFixtureSongSelectCropMode = mode;
        }

        public static void ConfigureBrowserFixturePageRetention(int mode)
        {
            // 1 = measured original, 2 = measured retention, 3 = force ordinary admission fallback.
            if (!OperatingSystem.IsBrowser() || mode is < 1 or > 3)
                throw new InvalidOperationException("The font page retention override is a browser fixture only.");

            pendingPageRetentionMode = mode;
            pageRetentionTraceStage = 0;
        }

        public static void MarkBrowserFixturePageRetentionStage(int stage)
        {
            if (OperatingSystem.IsBrowser() && stage is >= 1 and <= 3)
                pageRetentionTraceStage = stage;
        }

        private static int pendingPageRetentionMode;
        private static int pageRetentionTraceStage;
        private static int browserFixtureCropMode;
        private static int browserFixtureSongSelectCropMode;
        private string songSelectPageOwner;

        protected override TextureUpload LoadCharacter(Character character)
        {
            if (!builtInStockResultsIcons)
                return base.LoadCharacter(character);

            if (retainedPages != null && character.Page is 5 or 7)
            {
                lock (retainedPages.Gate)
                    return loadCharacter(character);
            }
            return loadCharacter(character);
        }

        private TextureUpload loadCharacter(Character character)
        {
            var results = BrowserStockResultsGlyphs.Find(character);
            int songMode = pageRetentionMode == 0 ? browserFixtureSongSelectCropMode : 0;
            if ((songMode == 0 && pageRetentionMode == 0) || character.Page is not (5 or 7))
                return results is { } known ? loadCrop(character, known, browserFixtureCropMode, "Results") : base.LoadCharacter(character);

            var song = BrowserStockSongSelectGlyphs.Find(character);
            string previousOwner = songSelectPageOwner;
            songSelectPageOwner = results?.Label ?? song?.Label ??
                FormattableString.Invariant($"other-{character.X}-{character.Y}-{character.Width}x{character.Height}");
            try
            {
                if (results is { } prior)
                    return loadCrop(character, prior, browserFixtureCropMode, "Results");
                return song is { } crop ? loadCrop(character, crop, songMode, "Song Select") : base.LoadCharacter(character);
            }
            finally { songSelectPageOwner = previousOwner; }
        }

        private TextureUpload loadCrop(Character character, BrowserStockResultsGlyphs.Crop crop, int mode, string scope)
        {
            long start = mode == 0 ? 0 : Stopwatch.GetTimestamp();
            if (mode != 1)
            {
                TextureUpload candidate = null;
                try
                {
                    stockFontMatches ??= BrowserStockResultsGlyphs.MatchesSource(Store.GetStream(AssetName),
                        BrowserStockResultsGlyphs.FontLength, BrowserStockResultsGlyphs.FontFingerprint);
                    if (mode != 4 && stockFontMatches == true && BrowserStockResultsGlyphs.MatchesSource(Store.GetStream(GetFilenameForPage(crop.Page)),
                        crop.Length, crop.Fingerprint))
                        candidate = BrowserStockResultsGlyphs.TryCreate(crop);
                }
                catch (Exception error) when (error is IOException or NotSupportedException or FormatException)
                {
                    // Font rendering must stay available if the built-in resource changes.
                }

                if (candidate != null)
                {
                    if (mode == 3)
                    {
                        try
                        {
                            using var reference = base.LoadCharacter(character);
                            if (candidate.Width != reference.Width || candidate.Height != reference.Height ||
                                !candidate.Data.SequenceEqual(reference.Data))
                                throw new InvalidDataException($"Built-in {scope} glyph crop does not match the stock decoder.");
                        }
                        catch
                        {
                            candidate.Dispose();
                            throw;
                        }
                    }
                    else
                        LoadedGlyphCount++;

                    if (mode != 0)
                        report(scope, crop.Label, mode == 3 ? "verified-exact-rgba" : "crop", start);
                    return candidate;
                }
            }

            var original = base.LoadCharacter(character);
            if (mode != 0)
                report(scope, crop.Label, mode == 1 ? "stock" : "fallback-stock", start);
            return original;
        }

        private static void report(string scope, string label, string path, long start)
            => Console.WriteLine(FormattableString.Invariant($"{scope} glyph crop: {label} {path} {Stopwatch.GetElapsedTime(start).TotalMilliseconds:F2}ms"));

        protected override TextureUpload GetPageImage(int page)
        {
            var eligibleCache = page is 5 or 7 ? retainedPages : null;
            bool traceRetention = pageRetentionMode != 0 && songSelectPageOwner != null && page is 5 or 7;
            if (eligibleCache?.TryGet(page, songSelectPageOwner, pageRetentionTraceStage) is { } retained)
                return retained;

            if (!texturePages.TryGetValue(page, out var image))
            {
                bool exact = eligibleCache != null && canRetainPage(page);
                loadedPageCount++;
                long pageStart = songSelectPageOwner == null ? 0 : Stopwatch.GetTimestamp();
                image = base.GetPageImage(page);
                double elapsed = traceRetention ? Stopwatch.GetElapsedTime(pageStart).TotalMilliseconds : 0;
                if (exact && image.Width == 1024 && image.Height == 1024 && image.HasContiguousImage &&
                    pageRetentionMode != 3 && eligibleCache.TryAdd(page, image, songSelectPageOwner, elapsed))
                    return image;

                if (traceRetention)
                    BrowserRetainedGlyphPages.Report(page, pageRetentionMode == 1 ? "stock-decode" : "fallback-stock",
                        songSelectPageOwner, elapsed);
                texturePages.Add(page, image);
                if (pageStart != 0 && !traceRetention)
                    Console.WriteLine(FormattableString.Invariant($"Song Select glyph page miss: page={page} owner={songSelectPageOwner} {Stopwatch.GetElapsedTime(pageStart).TotalMilliseconds:F2}ms"));
            }

            return image;
        }

        private bool canRetainPage(int page)
        {
            ref bool? compatible = ref (page == 5 ? ref retainPage5 : ref retainPage7);
            if (compatible.HasValue)
                return compatible.Value;

            try
            {
                stockFontMatches ??= BrowserStockResultsGlyphs.MatchesSource(Store.GetStream(AssetName),
                    BrowserStockResultsGlyphs.FontLength, BrowserStockResultsGlyphs.FontFingerprint);
                compatible = stockFontMatches == true && BrowserStockResultsGlyphs.MatchesSource(
                    Store.GetStream(GetFilenameForPage(page)), page == 5 ? 53062 : 48925,
                    page == 5 ? 0x3ccb591bbf800d18UL : 0x8cde254c172aadc4UL);
            }
            catch (Exception error) when (error is IOException or NotSupportedException)
            {
                compatible = false;
            }
            return compatible.Value;
        }

        private int loadedPageCount;

        public override string ToString() => $@"GlyphStore({AssetName}) LoadedPages:{loadedPageCount} LoadedGlyphs:{LoadedGlyphCount}";

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);

            retainedPages?.Dispose();
            texturePages.Dispose();
        }
    }
}
