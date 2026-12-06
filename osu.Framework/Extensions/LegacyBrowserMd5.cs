// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// Browser fallback for legacy file and beatmap identifiers. MD5 is not used as a security primitive.

using System;
using System.Buffers.Binary;
using System.IO;
using System.Numerics;

namespace osu.Framework.Extensions
{
    internal static class LegacyBrowserMd5
    {
        private static readonly int[] shifts = { 7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21 };
        private static readonly uint[] constants =
        {
            0xd76aa478u, 0xe8c7b756u, 0x242070dbu, 0xc1bdceeeu, 0xf57c0fafu, 0x4787c62au, 0xa8304613u, 0xfd469501u,
            0x698098d8u, 0x8b44f7afu, 0xffff5bb1u, 0x895cd7beu, 0x6b901122u, 0xfd987193u, 0xa679438eu, 0x49b40821u,
            0xf61e2562u, 0xc040b340u, 0x265e5a51u, 0xe9b6c7aau, 0xd62f105du, 0x02441453u, 0xd8a1e681u, 0xe7d3fbc8u,
            0x21e1cde6u, 0xc33707d6u, 0xf4d50d87u, 0x455a14edu, 0xa9e3e905u, 0xfcefa3f8u, 0x676f02d9u, 0x8d2a4c8au,
            0xfffa3942u, 0x8771f681u, 0x6d9d6122u, 0xfde5380cu, 0xa4beea44u, 0x4bdecfa9u, 0xf6bb4b60u, 0xbebfbc70u,
            0x289b7ec6u, 0xeaa127fau, 0xd4ef3085u, 0x04881d05u, 0xd9d4d039u, 0xe6db99e5u, 0x1fa27cf8u, 0xc4ac5665u,
            0xf4292244u, 0x432aff97u, 0xab9423a7u, 0xfc93a039u, 0x655b59c3u, 0x8f0ccc92u, 0xffeff47du, 0x85845dd1u,
            0x6fa87e4fu, 0xfe2ce6e0u, 0xa3014314u, 0x4e0811a1u, 0xf7537e82u, 0xbd3af235u, 0x2ad7d2bbu, 0xeb86d391u,
        };

        public static byte[] HashData(Stream stream)
        {
            Span<uint> state = stackalloc uint[] { 0x67452301u, 0xefcdab89u, 0x98badcfeu, 0x10325476u };
            Span<byte> block = stackalloc byte[64];
            ulong length = 0;
            int count;

            while ((count = stream.ReadAtLeast(block, block.Length, false)) == block.Length)
            {
                transform(block, state);
                length += 64;
            }

            length += (uint)count;
            block[count..].Clear();
            block[count] = 0x80;

            if (count >= 56)
            {
                transform(block, state);
                block.Clear();
            }

            BinaryPrimitives.WriteUInt64LittleEndian(block[56..], unchecked(length * 8));
            transform(block, state);

            byte[] result = new byte[16];
            for (int i = 0; i < state.Length; i++)
                BinaryPrimitives.WriteUInt32LittleEndian(result.AsSpan(i * 4), state[i]);

            return result;
        }

        private static void transform(ReadOnlySpan<byte> block, Span<uint> state)
        {
            Span<uint> words = stackalloc uint[16];
            for (int i = 0; i < words.Length; i++)
                words[i] = BinaryPrimitives.ReadUInt32LittleEndian(block[(i * 4)..]);

            uint a = state[0], b = state[1], c = state[2], d = state[3];
            unchecked
            {
                for (int i = 0; i < 64; i++)
                {
                    uint f;
                    int g;
                    if (i < 16) { f = (b & c) | (~b & d); g = i; }
                    else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
                    else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
                    else { f = c ^ (b | ~d); g = (7 * i) & 15; }

                    uint next = b + BitOperations.RotateLeft(a + f + constants[i] + words[g], shifts[(i / 16) * 4 + (i & 3)]);
                    (a, b, c, d) = (d, next, b, c);
                }

                state[0] += a;
                state[1] += b;
                state[2] += c;
                state[3] += d;
            }
        }

    }
}
