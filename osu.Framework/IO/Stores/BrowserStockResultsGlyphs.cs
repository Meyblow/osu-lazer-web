// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#nullable enable

using System;
using System.IO;
using osu.Framework.Graphics.Textures;
using SharpFNT;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Advanced;
using SixLabors.ImageSharp.PixelFormats;

namespace osu.Framework.IO.Stores
{
    internal static class BrowserStockResultsGlyphs
    {
        public const int FontLength = 19035;
        public const ulong FontFingerprint = 0xc76a5e95b171c0e0UL;
        public const string Asset = "Fonts/FontAwesome5/FontAwesome-Solid";

        internal readonly record struct Crop(string Label, int Page, int X, int Y, int Width, int Height, int Length, ulong Fingerprint, string Runs)
        {
            public bool Matches(Character character) => character.Page == Page && character.X == X &&
                                                         character.Y == Y && character.Width == Width && character.Height == Height;
        }

        // Generated from the pinned built-in BMFont and indexed PNGs. All palette RGB channels,
        // including fully transparent pixels, are white. The generator verifies each exact source hash.
        private static readonly Crop[] crops =
        {
                new Crop("redo", 5, 705, 0, 93, 93, 53062, 0x3ccb591bbf800d18UL,
                    "UAABbwHvCf8BvwEPKAADPwR/AW8CPwEfHAABLwz/Aa8iAAEPAU8BjwG/Ad8M/wHvAb8BfwFPAR8XAAE/DP8Bvx8AAS8BjwHPFv8BzwFvAS8UAAE/DP8Bvx" +
                    "wAAR8BbwHfHP8B3wF/AR8RAAE/DP8BvxoAAT8BvyL/Aa8BPw8AAT8M/wG/GAABPwG/Jv8B3wFfDQABHwz/Ab8WAAEfAb8q/wHfAU8MAAz/Ab8VAAF/Lv8B" +
                    "vwE/CgAM/wG/EwABLwHfMf8BjwEPCAAM/wG/EgABbzT/Ae8BTwcADP8BvxAAAQ8Brzf/Aa8BDwUAAe8L/wG/DwABDwHPOf8BzwEvBAABvwv/Ab8OAAEvAe" +
                    "87/wHvAU8DAAG/C/8Bvw0AAS8B7xv/Ae8EvwHfHf8BXwIAAb8L/wG/DAABLwHvF/8BzwGPAU8BLwgAAQ8BPwF/Aa8B7xj/AV8BAAG/C/8BvwsAAR8B7xX/" +
                    "Ab8BXwEPEQABTwGfAe8W/wFfAb8L/wG/CgABDwHPE/8B7wF/AR8WAAEPAV8B3xX/Ac8L/wG/CgABzxL/Ae8BfwEPGwABXwHfH/8BvwkAAY8S/wGvAR8fAA" +
                    "FfAe8d/wG/CAABTxH/Ae8BXyIAAQ8Bnxz/Ab8HAAEfAe8Q/wHfAS8lAAE/Ae8a/wG/BwABrxD/Ac8BDycAAQ8Bvxn/Ab8GAAE/EP8BnysAAY8Y/wG/BgAB" +
                    "3w//AZ8tAAFfF/8BvwUAAX8P/wG/LwABXxb/Ab8FAAHvDv8BzwEPMAABbxX/Ab8EAAFfDv8B7wEvMgABnxT/Ab8EAAHfDv8BPyAAAV8GvwV/AU8EPwEfAQ" +
                    "ABDwHPE/8BvwMAAV8O/wF/IAABLyj/Ab8DAAG/Df8B3wEPIAABfyj/Ab8CAAEfDv8BTyEAAX8o/wG/AgABbw3/Ad8iAAF/KP8BvwIAAd8N/wFfIgABfyj/" +
                    "Ab8BAAEfDf8B3yMAAX8o/wG/AQABXw3/AX8jAAF/KP8BvwEAAZ8N/wEfIwABfyj/Ab8BAAHfDP8BzyQAAX8o/wG/AQ8N/wF/JAABfyj/Ab8BPw3/AT8kAA" +
                    "FPKP8BvwFfDf8mAAHPJv8B7wE/AX8M/wHPJwABLyU/AQ8BAAGvDP8Bv08AAb8M/wF/TwABvwz/AX9PAAG/DP8Bf08AAd8M/wFPTwAB7wz/AT9PAAG/DP8B" +
                    "f08AAb8M/wF/TwABvwz/AX9PAAG/DP8Br08AAX8M/wHPTwABbw3/TwABPw3/AS9OAAEPDf8Bf08AAe8M/wG/TwABrw3/AR9OAAFfDf8Bb04AAR8N/wHPTw" +
                    "AB3w3/AT9OAAGPDf8Bv04AAR8O/wE/TgABzw3/Ac9OAAFvDv8Bf00AAQ8B7w3/Ae8BL00AAX8O/wHfAQ9MAAEPAe8O/wHPTQABfw//AZ9MAAEPAe8P/wFv" +
                    "TAABXxD/AX8sAAEfHwABvxD/AZ8BDygAAS8B3wH/Ad8BLx0AAS8R/wHPAQ8mAAFvBP8B7wEvHQABbxH/Ae8BLyMAAR8Bvwb/Ae8BLx0AAa8S/wGPAQ8fAA" +
                    "EPAX8J/wHvAS8cAAEPAd8S/wHfAV8cAAEPAX8B7wv/Ae8BLxwAAS8B7xP/Ad8BXxgAAR8BjwHvDv8B7wEvHAABLwHvFP8B7wGfAT8SAAEfAW8BzxL/Ae8B" +
                    "LxwAAV8X/wHvAa8BXwE/CgABHwFPAY8Bzxb/Aa8dAAFfG/8B3wK/Aa8BfwGfAr8B7xr/Ad8eAAFPAe88/wF/HwABLwHvOv8BfyEAAS8Bzzf/Ae8BPyMAAQ" +
                    "8BnzX/Ab8BHyYAAV8B7zH/Ae8BbykAAR8Bry//AZ8BDywAAT8B3yv/Aa8BHzAAAV8B3yf/AZ8BPzQAAV8B3yL/Ae8BjwEfOAABTwGfHv8BrwFfAQ88AAEP" +
                    "AV8BrwHvFv8B7wGvAV8BD0MAAT8BfwG/Ad8O/wHvAb8BfwE/TAABPwFPBH8BvwGPAn8BbwE/AQ8pAA=="),
                new Crop("book", 3, 870, 882, 83, 94, 55512, 0xd81f9b4d9daa3e89UL,
                    "DAABHwFfAa8BvwHPPf8B3wGvAS8MAAFfAc9F/wFPCQABPwHfR/8B7wEPBwABn0r/AT8FAAEPAc9L/wF/BAABDwHfTP8BfwQAAc9N/wF/AwABn07/AX8CAA" +
                    "E/T/8BfwIAAb9P/wF/AQABT1D/AX8BAAGvUP8BfwEPUf8BfwFPUf8Cf1H/AX8Br1H/AX8Bv1H/AX8Bz1H/AX9S/wF/Uv8Bf1L/AX9S/wF/Uv8Bfxj/AZ8n" +
                    "fwHfEf8Bfxf/Ab8oAAFPEf8Bfxf/Ab8oAAE/Ef8Bfxf/Ab8oAAE/Ef8Bfxf/Ab8oAAE/Ef8Bfxf/Ab8oAAFPEf8Bfxj/Aa8mfwGPAd8R/wF/Uv8Bf1L/AX" +
                    "9S/wF/Uv8Bf1L/AX8X/wHvAV8mPwFPAb8R/wF/F/8BvygAAT8R/wF/F/8BvygAAT8R/wF/F/8BvygAAT8R/wF/F/8BvygAAT8R/wF/F/8BzygAAV8R/wF/" +
                    "GP8B3ya/Ac8S/wF/Uv8Bf1L/AX9S/wF/Uv8Bf1L/AX9S/wF/Uv8Bf1L/AX9S/wF/Uv8Bf1L/AX9S/wF/Uv8Bf1L/AX9S/wF/Uv8Bf1L/AX9S/wF/Uv8Bf1" +
                    "L/AX9S/wF/Uv8Bf1L/AX9S/wF/Uv8BX1L/AS9R/wGvAQBQ/wHfAQ8BABD/Ad8BrzR/Ad8J/wGvAgAO/wG/AR82AAG/Cf8BfwIADf8BjzgACv8BfwIADP8B" +
                    "zzkACv8BPwIADP8BTzkACv8BPwIADP8BDzkACv8BPwIAAd8L/zoACv8BPwIAAb8L/wEPOQAK/wE/AgABvwv/AU85AAr/AT8CAAF/C/8BzzkACv8BPwIAAV" +
                    "8M/wGPOAAK/wF/AgABDw3/Ab8BHzYAAb8J/wF/AwABvw7/Ad81vwHvCf8BrwMAAV9O/wHfAQ8DAAHfTv8BvwMAAU9P/wEvAwABv07/AW8DAAEPAc9N/wF/" +
                    "BAABLwHvTP8BfwUAAS8B30v/AX8GAAEPAc9K/wFPCAABbwHvR/8B7wEfCQABDwF/Ae9F/wFvDQABLwGPAb8B7z//Ac8BTwIA")
        };

        public static Crop? Find(Character character)
        {
            foreach (var crop in crops)
            {
                if (crop.Matches(character))
                    return crop;
            }
            return null;
        }

        // Compatibility guard for these shipped embedded assets, not an authentication boundary.
        // On unsupported/missing or changed input retain the ordinary page-decoding behavior.
        public static bool MatchesSource(Stream? stream, int length, ulong fingerprint)
        {
            using (stream)
            {
                if (stream == null)
                    return false;

                ulong hash = 0xcbf29ce484222325UL;
                Span<byte> data = stackalloc byte[512];
                int seen = 0;
                for (int n; (n = stream.Read(data)) != 0;)
                {
                    seen += n;
                    if (seen > length)
                        return false;
                    foreach (byte value in data[..n])
                        hash = unchecked((hash ^ value) * 0x100000001b3UL);
                }

                return seen == length && hash == fingerprint;
            }
        }

        public static TextureUpload? TryCreate(Crop crop)
        {
            byte[] runs = Convert.FromBase64String(crop.Runs);
            if ((runs.Length & 1) != 0)
                return null;

            int length = 0;
            for (int i = 0; i < runs.Length; i += 2)
            {
                if (runs[i] == 0)
                    return null;
                length += runs[i];
            }

            if (length != crop.Width * crop.Height)
                return null;

            var image = new Image<Rgba32>(SixLabors.ImageSharp.Configuration.Default, crop.Width, crop.Height);
            int iRun = 0;
            int left = runs[0];
            byte alpha = runs[1];
            for (int y = 0; y < crop.Height; y++)
            {
                Span<Rgba32> row = image.DangerousGetPixelRowMemory(y).Span;
                for (int x = 0; x < row.Length; x++)
                {
                    if (left == 0)
                    {
                        iRun += 2;
                        left = runs[iRun];
                        alpha = runs[iRun + 1];
                    }
                    row[x] = new Rgba32(255, 255, 255, alpha);
                    left--;
                }
            }

            return new TextureUpload(image);
        }
    }
}
