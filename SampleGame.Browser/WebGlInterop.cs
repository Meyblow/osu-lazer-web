using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using osu.Framework.Graphics;
using osu.Framework.Graphics.Primitives;
using osu.Framework.Graphics.Rendering;
using osu.Framework.Graphics.Rendering.Browser;
using osu.Framework.Graphics.Textures;
using osuTK;
using osuTK.Graphics;
using SixLabors.ImageSharp.PixelFormats;

internal sealed partial class WebGlInterop : IBrowserGraphics
{
    private readonly bool reuseDrawState;
    private readonly MaskingInfo[] cachedMasks = new MaskingInfo[16];
    private int cachedMaskCount = -1;
    private Matrix4 cachedProjection;
    private bool hasProjection;
    private readonly bool batchGlState;
    private readonly int[] pendingState = new int[26];
    private int pendingFlags;
    private readonly bool usePinnedVertices;
    private const int maxMergedFloats = 4095 * 4 * 15;
    private readonly float[]? mergedVertices;
    private readonly MaskingInfo[]? mergedMasks;
    private int mergedLength;
    private int mergedMaskCount;
    private int mergedTexture;
    private Matrix4 mergedProjection;

    public WebGlInterop(bool reuseDrawState = false, bool batchGlState = false, bool supportsPaths = false, bool mergeEquivalentDraws = false,
                        bool usePinnedVertices = false)
    {
        this.reuseDrawState = reuseDrawState;
        this.batchGlState = batchGlState;
        SupportsPaths = supportsPaths;
        this.usePinnedVertices = usePinnedVertices;
        if (mergeEquivalentDraws)
        {
            mergedVertices = new float[maxMergedFloats];
            mergedMasks = new MaskingInfo[16];
        }
    }

    public int MaximumTextureSize => GetMaximumTextureSize();
    public bool SupportsPaths { get; }
    public void SetPathTexture(int textureId) { flushMergedDraw(); PathTexture(textureId); }
    public void DrawPathPrepass(ReadOnlySpan<float> vertices, Matrix4 projection, ReadOnlySpan<byte> uniforms)
    {
        flushMergedDraw();
        flushGlState();
        Prepass(View(MemoryMarshal.AsBytes(vertices)),
                View(MemoryMarshal.AsBytes(MemoryMarshal.CreateReadOnlySpan(ref projection, 1))), View(uniforms));
    }

    [JSImport("gl.pathTexture", "web-graphics")]
    private static partial void PathTexture(int id);
    [JSImport("gl.pathPrepass", "web-graphics")]
    private static partial void Prepass([JSMarshalAs<JSType.MemoryView>] Span<byte> vertices,
                                        [JSMarshalAs<JSType.MemoryView>] Span<byte> projection,
                                        [JSMarshalAs<JSType.MemoryView>] Span<byte> uniforms);
    public void Begin(Vector2 logicalSize)
    {
        // Re-send state at each frame boundary, also after a WebGL context restore.
        cachedMaskCount = -1;
        hasProjection = false;
        pendingFlags = 0;
        Begin(logicalSize.X, logicalSize.Y);
    }
    public void Clear(ClearInfo clear)
    {
        flushMergedDraw();
        flushGlState();
        Clear(clear.Colour.R, clear.Colour.G, clear.Colour.B, clear.Colour.A, clear.Depth, clear.Stencil);
    }

    public void SetBlendMask(BlendingMask mask)
    {
        flushMergedDraw();
        if (!batchGlState) { ColourMask((int)mask); return; }
        pendingState[6] = (int)mask;
        pendingFlags |= 2;
    }

    public void SetDepth(DepthInfo depth)
    {
        flushMergedDraw();
        if (!batchGlState) { Depth(depth.DepthTest, depth.WriteDepth, (int)depth.Function); return; }
        pendingState[7] = depth.DepthTest ? 1 : 0;
        pendingState[8] = depth.WriteDepth ? 1 : 0;
        pendingState[9] = (int)depth.Function;
        pendingFlags |= 4;
    }

    public void SetStencil(StencilInfo s)
    {
        flushMergedDraw();
        if (!batchGlState)
        {
            Stencil(s.StencilTest, (int)s.TestFunction, s.TestValue, s.Mask,
                    (int)s.StencilTestFailOperation, (int)s.DepthTestFailOperation, (int)s.TestPassedOperation);
            return;
        }
        pendingState[10] = s.StencilTest ? 1 : 0;
        pendingState[11] = (int)s.TestFunction;
        pendingState[12] = unchecked((int)s.TestValue);
        pendingState[13] = unchecked((int)s.Mask);
        pendingState[14] = (int)s.StencilTestFailOperation;
        pendingState[15] = (int)s.DepthTestFailOperation;
        pendingState[16] = (int)s.TestPassedOperation;
        pendingFlags |= 8;
    }

    public void SetBlend(BlendingParameters blend)
    {
        flushMergedDraw();
        if (!batchGlState)
        {
            Blend((int)blend.Source, (int)blend.Destination, (int)blend.SourceAlpha,
                  (int)blend.DestinationAlpha, (int)blend.RGBEquation, (int)blend.AlphaEquation);
            return;
        }
        pendingState[0] = (int)blend.Source;
        pendingState[1] = (int)blend.Destination;
        pendingState[2] = (int)blend.SourceAlpha;
        pendingState[3] = (int)blend.DestinationAlpha;
        pendingState[4] = (int)blend.RGBEquation;
        pendingState[5] = (int)blend.AlphaEquation;
        pendingFlags |= 1;
    }

    public void SetScissor(RectangleI rectangle, bool enabled)
    {
        flushMergedDraw();
        if (!batchGlState) { Scissor(rectangle.X, rectangle.Y, rectangle.Width, rectangle.Height, enabled); return; }
        pendingState[17] = rectangle.X;
        pendingState[18] = rectangle.Y;
        pendingState[19] = rectangle.Width;
        pendingState[20] = rectangle.Height;
        pendingState[21] = enabled ? 1 : 0;
        pendingFlags |= 16;
    }
    public void Upload(int id, int width, int height, TextureFilteringMode filtering, RectangleI bounds, ReadOnlySpan<Rgba32> pixels)
    {
        flushMergedDraw();
        Upload(id, width, height, filtering == TextureFilteringMode.Linear, bounds.X, bounds.Y, bounds.Width, bounds.Height, View(MemoryMarshal.AsBytes(pixels)));
    }
    public void Delete(int id) { flushMergedDraw(); DeleteTexture(id); }
    public void SetViewport(RectangleI bounds)
    {
        flushMergedDraw();
        if (!batchGlState) { Viewport(bounds.X, bounds.Y, bounds.Width, bounds.Height); return; }
        pendingState[22] = bounds.X;
        pendingState[23] = bounds.Y;
        pendingState[24] = bounds.Width;
        pendingState[25] = bounds.Height;
        pendingFlags |= 32;
    }

    public void SetFrameBuffer(int id, int width, int height, RenderBufferFormat? attachment)
    {
        flushMergedDraw();
        // Scissor and viewport coordinates are relative to the currently bound target.
        flushGlState();
        FrameBuffer(id, width, height, (int?)attachment ?? -1);
    }

    private void flushGlState()
    {
        if (pendingFlags == 0) return;
        ApplyState(pendingFlags, pendingState);
        pendingFlags = 0;
    }
    public void DeleteFrameBuffer(int id) { flushMergedDraw(); RemoveFrameBuffer(id); }
    public void EndFrame() => flushMergedDraw();

    public void DrawQuads(int textureId, ReadOnlySpan<float> vertices, Matrix4 projection, ReadOnlySpan<MaskingInfo> masks, string effect, ReadOnlySpan<byte> uniforms)
    {
        if (mergedVertices == null || mergedMasks == null || effect.Length != 0 || !uniforms.IsEmpty || vertices.Length > maxMergedFloats)
        {
            flushMergedDraw();
            drawCurrent(textureId, vertices, projection, masks, effect, uniforms);
            return;
        }

        if (mergedLength != 0 &&
            (vertices.Length > maxMergedFloats - mergedLength || textureId != mergedTexture ||
             !projection.Equals(mergedProjection) || masks.Length != mergedMaskCount ||
             !masks.SequenceEqual(mergedMasks.AsSpan(0, mergedMaskCount))))
            flushMergedDraw();

        if (mergedLength == 0)
        {
            mergedTexture = textureId;
            mergedProjection = projection;
            mergedMaskCount = masks.Length;
            masks.CopyTo(mergedMasks);
        }

        vertices.CopyTo(mergedVertices.AsSpan(mergedLength));
        mergedLength += vertices.Length;
    }

    private void flushMergedDraw()
    {
        if (mergedLength == 0)
            return;

        int length = mergedLength;
        mergedLength = 0;
        drawCurrent(mergedTexture, mergedVertices.AsSpan(0, length), mergedProjection, mergedMasks.AsSpan(0, mergedMaskCount),
                    string.Empty, default);
    }

    private void drawCurrent(int textureId, ReadOnlySpan<float> vertices, Matrix4 projection, ReadOnlySpan<MaskingInfo> masks, string effect, ReadOnlySpan<byte> uniforms)
    {
        bool maskProbe = BrowserMaskCostProbe.Active;
        long sampleStart = maskProbe ? BrowserMaskCostProbe.StartSubmit() : 0;
        const int stride = 40;
        bool masksChanged = !reuseDrawState || cachedMaskCount != masks.Length ||
                            !masks.SequenceEqual(cachedMasks.AsSpan(0, masks.Length));
        long compared = sampleStart == 0 ? 0 : System.Diagnostics.Stopwatch.GetTimestamp();
        bool projectionChanged = !reuseDrawState || !hasProjection || !projection.Equals(cachedProjection);
        if (reuseDrawState && masksChanged)
        {
            masks.CopyTo(cachedMasks);
            cachedMaskCount = masks.Length;
        }
        if (reuseDrawState && projectionChanged)
        {
            cachedProjection = projection;
            hasProjection = true;
        }

        int maskCount = masksChanged ? masks.Length : 0;
        Span<float> data = stackalloc float[maskCount * stride];
        for (int i = 0; i < maskCount; i++)
        {
            var m = masks[i];
            var matrix = m.ToMaskingSpace;
            int offset = i * stride;
            data[offset] = matrix.Row0.X;
            data[offset + 1] = matrix.Row0.Y;
            data[offset + 2] = matrix.Row0.Z;
            data[offset + 3] = m.BorderThickness;
            data[offset + 4] = matrix.Row1.X;
            data[offset + 5] = matrix.Row1.Y;
            data[offset + 6] = matrix.Row1.Z;
            data[offset + 7] = m.EdgeOffset.X;
            data[offset + 8] = matrix.Row2.X;
            data[offset + 9] = matrix.Row2.Y;
            data[offset + 10] = matrix.Row2.Z;
            data[offset + 11] = m.EdgeOffset.Y;
            data[offset + 12] = m.MaskingRect.Left;
            data[offset + 13] = m.MaskingRect.Top;
            data[offset + 14] = m.MaskingRect.Right;
            data[offset + 15] = m.MaskingRect.Bottom;
            data[offset + 16] = m.CornerRadius;
            data[offset + 17] = m.CornerExponent;
            data[offset + 18] = m.BlendRange;
            data[offset + 19] = m.AlphaExponent;
            if (m.BorderThickness > 0)
            {
                writeColour(data.Slice(offset + 20, 4), m.BorderColour.TopLeft.SRGB);
                writeColour(data.Slice(offset + 24, 4), m.BorderColour.BottomLeft.SRGB);
                writeColour(data.Slice(offset + 28, 4), m.BorderColour.TopRight.SRGB);
                writeColour(data.Slice(offset + 32, 4), m.BorderColour.BottomRight.SRGB);
            }
            else
                data.Slice(offset + 20, 16).Clear();
            data[offset + 36] = m.HollowCornerRadius;
            data[offset + 37] = m.Hollow ? 1 : 0;
            data[offset + 38] = data[offset + 39] = 0;
        }

        long encoded = sampleStart == 0 ? 0 : System.Diagnostics.Stopwatch.GetTimestamp();
        Span<byte> projectionBytes = View(projectionChanged ? MemoryMarshal.AsBytes(MemoryMarshal.CreateReadOnlySpan(ref projection, 1)) : default);
        Span<byte> maskBytes = MemoryMarshal.AsBytes(data);
        Span<int> state = pendingFlags == 0 ? default : pendingState;
        if (usePinnedVertices && !vertices.IsEmpty)
        {
            // The browser immediately submits bufferData/bufferSubData and never retains this view.
            unsafe
            {
                fixed (float* pointer = vertices)
                    DrawPinned(textureId, unchecked((int)(nuint)pointer), vertices.Length * sizeof(float), projectionBytes, maskBytes,
                               effect, View(uniforms), masksChanged, pendingFlags, state);
            }
        }
        else
        {
            Draw(textureId, View(MemoryMarshal.AsBytes(vertices)), projectionBytes, maskBytes, effect,
                 View(uniforms), masksChanged, pendingFlags, state);
        }
        if (maskProbe)
            BrowserMaskCostProbe.EndSubmit(masksChanged, maskCount, sampleStart, compared, encoded,
                sampleStart == 0 ? 0 : System.Diagnostics.Stopwatch.GetTimestamp());
        pendingFlags = 0;
    }

    private static void writeColour(Span<float> output, Color4 colour)
    {
        output[0] = colour.R;
        output[1] = colour.G;
        output[2] = colour.B;
        output[3] = colour.A;
    }

    // JS synchronously consumes these memory views; no JS callback may write into them or retain them.
    private static Span<byte> View(ReadOnlySpan<byte> data) =>
        MemoryMarshal.CreateSpan(ref MemoryMarshal.GetReference(data), data.Length);

    [JSImport("gl.maxTextureSize", "web-graphics")]
    private static partial int GetMaximumTextureSize();
    [JSImport("gl.begin", "web-graphics")]
    private static partial void Begin(double width, double height);
    [JSImport("gl.clear", "web-graphics")]
    private static partial void Clear(double red, double green, double blue, double alpha, double depth, int stencil);
    [JSImport("gl.colourMask", "web-graphics")]
    private static partial void ColourMask(int bits);
    [JSImport("gl.depth", "web-graphics")]
    private static partial void Depth(bool test, bool write, int function);
    [JSImport("gl.stencil", "web-graphics")]
    private static partial void Stencil(bool test, int function, int value, int mask, int fail, int depthFail, int passed);
    [JSImport("gl.blend", "web-graphics")]
    private static partial void Blend(int source, int destination, int sourceAlpha, int destinationAlpha, int rgb, int alpha);
    [JSImport("gl.scissor", "web-graphics")]
    private static partial void Scissor(int x, int y, int width, int height, bool enabled);
    [JSImport("gl.upload", "web-graphics")]
    private static partial void Upload(int id, int width, int height, bool linear, int x, int y, int w, int h,
                                       [JSMarshalAs<JSType.MemoryView>] Span<byte> pixels);
    [JSImport("gl.deleteTexture", "web-graphics")]
    private static partial void DeleteTexture(int id);
    [JSImport("gl.viewport", "web-graphics")]
    private static partial void Viewport(int x, int y, int width, int height);
    [JSImport("gl.frameBuffer", "web-graphics")]
    private static partial void FrameBuffer(int id, int width, int height, int attachment);
    [JSImport("gl.removeFrameBuffer", "web-graphics")]
    private static partial void RemoveFrameBuffer(int id);
    [JSImport("gl.applyState", "web-graphics")]
    private static partial void ApplyState(int flags, [JSMarshalAs<JSType.MemoryView>] Span<int> state);
    [JSImport("gl.draw", "web-graphics")]
    private static partial void Draw(int textureId, [JSMarshalAs<JSType.MemoryView>] Span<byte> vertices,
                                     [JSMarshalAs<JSType.MemoryView>] Span<byte> matrix, [JSMarshalAs<JSType.MemoryView>] Span<byte> mask, string effect, [JSMarshalAs<JSType.MemoryView>] Span<byte> uniforms, bool masksChanged, int stateFlags, [JSMarshalAs<JSType.MemoryView>] Span<int> state);
    [JSImport("gl.drawPinned", "web-graphics")]
    private static partial void DrawPinned(int textureId, int vertexPointer, int vertexBytes,
                                           [JSMarshalAs<JSType.MemoryView>] Span<byte> matrix,
                                           [JSMarshalAs<JSType.MemoryView>] Span<byte> mask, string effect,
                                           [JSMarshalAs<JSType.MemoryView>] Span<byte> uniforms, bool masksChanged, int stateFlags,
                                           [JSMarshalAs<JSType.MemoryView>] Span<int> state);
}

