// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using osu.Framework.Graphics.Primitives;
using osu.Framework.Graphics.Textures;
using osuTK;
using osuTK.Graphics;
using SixLabors.ImageSharp.PixelFormats;

namespace osu.Framework.Graphics.Rendering.Browser
{
    /// <summary>
    /// Synchronous transport for browser rendering. Implementations must not retain incoming spans.
    /// </summary>
    public interface IBrowserGraphics
    {
        int MaximumTextureSize { get; }
        void Begin(Vector2 logicalSize);
        void EndFrame() { }
        void Clear(ClearInfo clear);
        void SetViewport(RectangleI viewport);
        void SetFrameBuffer(int id, int width, int height, RenderBufferFormat? attachment);
        void DeleteFrameBuffer(int id);
        void SetBlend(BlendingParameters blend);
        void SetBlendMask(BlendingMask mask);
        void SetDepth(DepthInfo depth);
        void SetStencil(StencilInfo stencil);
        void SetScissor(RectangleI rectangle, bool enabled);
        void Upload(int id, int width, int height, TextureFilteringMode filtering, RectangleI bounds, ReadOnlySpan<Rgba32> pixels);
        void Delete(int id);
        // TexturedVertex2D layout, 15 floats. Four sequential vertices form one quad.
        void DrawQuads(int textureId, ReadOnlySpan<float> vertices, Matrix4 projection, ReadOnlySpan<MaskingInfo> masks, string effect, ReadOnlySpan<byte> uniforms);
        /// <summary>Whether this bridge provides the two-pass path pipeline.</summary>
        bool SupportsPaths => false;
        void SetPathTexture(int textureId) => throw new NotSupportedException();
        void DrawPathPrepass(ReadOnlySpan<float> vertices, Matrix4 projection, ReadOnlySpan<byte> uniforms) => throw new NotSupportedException();
    }
}

