// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using osu.Framework.Graphics.Lines;
using osu.Framework.Graphics.Shaders;
using System.Threading;
using System.Runtime.InteropServices;
using osu.Framework.Graphics.Primitives;
using osu.Framework.Graphics.Rendering.Dummy;
using osu.Framework.Graphics.Rendering.Vertices;
using osu.Framework.Graphics.Textures;
using osuTK;
using osuTK.Graphics;

namespace osu.Framework.Graphics.Rendering.Browser
{
    // Provisional backbuffer renderer. Inherits no-op offscreen buffers, uniforms and shader objects;
    // the browser implements the fixed textured-quad program. Not a generic GLSL backend.
    internal sealed class BrowserQuadRenderer : DummyRenderer
    {
        private const int max_mask_layers = 16;
        private readonly IBrowserGraphics graphics;
        private int currentTexture;
        private int nextTexture;
        private RectangleI rectangle;
        private bool scissorEnabled;
        internal bool CaptureSharedPathBatchUses { get; set; }
        private BrowserBatch<Path.PathDrawNode.PathVertex>? sharedPathBatch;
        private bool sharedPathBatchBorrowed;
        internal int SharedPathBatchUses { get; private set; }
        internal bool MeasureFixtureSubmission { get; set; }
        internal long FixtureSubmissionTicks { get; set; }

        public BrowserQuadRenderer(IBrowserGraphics graphics)
        {
            this.graphics = graphics;
        }

        internal IVertexBatch<Path.PathDrawNode.PathVertex>? BorrowSharedPathBatch()
        {
            if (!graphics.SupportsPaths || sharedPathBatchBorrowed)
                return null;

            var batch = sharedPathBatch ??= new BrowserBatch<Path.PathDrawNode.PathVertex>(this, Path.PathDrawNode.BatchSize, true);
            if (batch.HasPendingVertices)
                throw new InvalidOperationException("The shared path batch still contains geometry from another path.");
            sharedPathBatchBorrowed = true;
            if (CaptureSharedPathBatchUses)
                SharedPathBatchUses++;
            return batch;
        }

        internal void ReturnSharedPathBatch(bool completed)
        {
            sharedPathBatchBorrowed = false;
            if (completed && sharedPathBatch!.HasPendingVertices)
                throw new InvalidOperationException("Path geometry was not flushed before releasing the shared batch.");
            if (!completed)
                sharedPathBatch!.Dispose();
        }

        protected internal override void BeginFrame(Vector2 windowSize)
        {
            graphics.Begin(windowSize);
            base.BeginFrame(windowSize);
        }

        protected internal override void FinishFrame()
        {
            base.FinishFrame();
            graphics.EndFrame();
        }

        protected override void ClearImplementation(ClearInfo clearInfo) => graphics.Clear(clearInfo);

        protected override void SetViewportImplementation(RectangleI viewport) => graphics.SetViewport(viewport);

        protected override void SetFrameBufferImplementation(IFrameBuffer? buffer)
        {
            if (BrowserMaskCostProbe.Active)
                BrowserMaskCostProbe.Invalidate();
            if (buffer is not BrowserFrameBuffer fb)
            {
                graphics.SetFrameBuffer(0, 0, 0, null);
                return;
            }

            fb.NativeTexture.Upload();
            graphics.SetFrameBuffer(fb.NativeTexture.Id, fb.NativeTexture.Width, fb.NativeTexture.Height, fb.Attachment);
        }

        protected override void DeleteFrameBufferImplementation(IFrameBuffer buffer)
        {
            if (buffer is BrowserFrameBuffer fb)
                graphics.DeleteFrameBuffer(fb.NativeTexture.Id);
        }

        public override IFrameBuffer CreateFrameBuffer(TexturePixelFormat textureFormat = TexturePixelFormat.R8G8B8A8Float,
                                                       RenderBufferFormat[]? formats = null,
                                                       TextureFilteringMode filteringMode = TextureFilteringMode.Linear)
        {
            // The path prepass only samples a normalized [0,1] distance from red;
            // RGBA8 is the portable WebGL2 fallback for the desktop R16Float target.
            if (textureFormat != TexturePixelFormat.R8G8B8A8Float && !(textureFormat == TexturePixelFormat.R16Float && graphics.SupportsPaths))
                throw new NotSupportedException("Browser render targets currently support RGBA8 only.");
            if (formats?.Length > 1)
                throw new NotSupportedException("WebGL render targets accept a single depth or depth-stencil attachment.");
            return new BrowserFrameBuffer(this, filteringMode, formats?.Length == 1 ? formats[0] : null);
        }

        public override bool IsDepthRangeZeroToOne => false;

        protected override void SetBlendImplementation(BlendingParameters blend) => graphics.SetBlend(blend);

        protected override void SetBlendMaskImplementation(BlendingMask blendingMask) => graphics.SetBlendMask(blendingMask);

        protected override void SetDepthInfoImplementation(DepthInfo depthInfo) => graphics.SetDepth(depthInfo);

        protected override void SetStencilInfoImplementation(StencilInfo stencilInfo) => graphics.SetStencil(stencilInfo);

        protected override void SetScissorImplementation(RectangleI scissor)
        {
            rectangle = scissor;
            graphics.SetScissor(rectangle, scissorEnabled);
        }

        protected override void SetScissorStateImplementation(bool enabled)
        {
            scissorEnabled = enabled;
            graphics.SetScissor(rectangle, scissorEnabled);
        }

        protected override bool SetTextureImplementation(INativeTexture? texture, int unit)
        {
            if (unit == 0)
                currentTexture = (texture as BrowserTexture)?.Id ?? 0;
            else if (unit == 1 && graphics.SupportsPaths)
                graphics.SetPathTexture((texture as BrowserTexture)?.Id ?? 0);
            return true;
        }

        protected override IVertexBatch<T> CreateQuadBatch<T>(int size, int maxBuffers)
        {
            if (typeof(T) == typeof(TexturedVertex2D))
                return new BrowserBatch<T>(this, size, false);
            if (typeof(T) == typeof(Path.PathDrawNode.PathVertex) && graphics.SupportsPaths)
                return new BrowserBatch<T>(this, size, true);
            return base.CreateQuadBatch<T>(size, maxBuffers);
        }

        protected override INativeTexture CreateNativeTexture(int width, int height, bool manualMipmaps = false,
                                                              TextureFilteringMode filteringMode = TextureFilteringMode.Linear,
                                                              Color4? initialisationColour = null)
            => new BrowserTexture(this, Interlocked.Increment(ref nextTexture), width, height, filteringMode);

        protected override IShaderPart CreateShaderPart(IShaderStore store, string name, byte[]? rawData, ShaderPartType partType)
            => new BrowserShaderPart(name);

        protected override IShader CreateShader(string name, IShaderPart[] parts, ShaderCompilationStore compilationStore)
            => new BrowserShader(this, parts.OfType<BrowserShaderPart>().Select(p => p.Name).FirstOrDefault(n => n.EndsWith(".fs", StringComparison.Ordinal)) ?? string.Empty);

        protected override IUniformBuffer<TData> CreateUniformBuffer<TData>() => new BrowserUniformBuffer<TData>(this);

        internal void FlushBufferIfActive(BrowserUniformBuffer buffer)
        {
            if (Shader is BrowserShader shader && shader.IsUsing(buffer))
                FlushCurrentBatch(null);
        }

        private void measureDrawQuads(ReadOnlySpan<float> vertices, bool path)
        {
            long start = Stopwatch.GetTimestamp();
            try
            {
                drawQuads(vertices, path);
            }
            finally
            {
                FixtureSubmissionTicks += Stopwatch.GetTimestamp() - start;
            }
        }

        private void drawQuads(ReadOnlySpan<float> vertices, bool path)
        {
            var activeShader = Shader as BrowserShader;
            if (path)
            {
                if (activeShader?.IsBound == true && activeShader.EffectName == "path-prepass")
                    graphics.DrawPathPrepass(vertices, ProjectionMatrix, activeShader.EffectUniforms);
                return;
            }

            bool maskProbe = BrowserMaskCostProbe.Active;
            long copyStart = maskProbe ? BrowserMaskCostProbe.StartCopy() : 0;
            Span<MaskingInfo> masks = stackalloc MaskingInfo[max_mask_layers];
            int maskCount = CopyActiveMasks(masks);
            if (maskProbe)
                BrowserMaskCostProbe.EndCopy(maskCount, copyStart);
            graphics.DrawQuads(currentTexture, vertices, ProjectionMatrix, masks[..maskCount],
                               activeShader?.IsBound == true ? activeShader.EffectName : string.Empty,
                               activeShader?.IsBound == true ? activeShader.EffectUniforms : default);
        }

        // Only the presently selected browser textured quad batch may take the direct path.
        internal bool CanReserveDefaultQuad => DefaultQuadBatch is BrowserBatch<TexturedVertex2D> batch && batch.CanReserveQuad;

        internal Span<TexturedVertex2D> ReserveDefaultQuad() => ((BrowserBatch<TexturedVertex2D>)DefaultQuadBatch).ReserveQuad();

        private sealed class BrowserBatch<T> : IVertexBatch<T>
            where T : unmanaged, IEquatable<T>, IVertex
        {
            private readonly BrowserQuadRenderer renderer;
            private readonly T[] vertices;
            private readonly bool path;
            private int count;

            public BrowserBatch(BrowserQuadRenderer renderer, int capacity, bool path)
            {
                this.renderer = renderer;
                this.path = path;
                Size = Math.Clamp(capacity, 4, 16380) / 4 * 4;
                vertices = new T[Size];
                AddAction = Add;
            }

            public int Size { get; }
            internal bool HasPendingVertices => count != 0;
            public Action<T> AddAction { get; }
            public bool CanReserveQuad => !path && (count & 3) == 0;

            public Span<T> ReserveQuad()
            {
                // Retain the stock flush order: activate (possibly flushing a different batch),
                // then flush this batch if full, before writing the first vertex.
                renderer.SetActiveBatch(this);
                if (count == Size)
                    Draw();

                int start = count;
                count += 4;
                return vertices.AsSpan(start, 4);
            }

            public void Add(T vertex)
            {
                renderer.SetActiveBatch(this);
                if (count == Size)
                    Draw();

                vertices[count++] = vertex;
            }

            public int Draw()
            {
                int drawn = count;
                if (drawn == 0)
                    return 0;

                if (drawn % 4 != 0)
                    throw new InvalidOperationException("The WebGL batch ended in an incomplete quad.");

                var span = MemoryMarshal.Cast<T, float>(vertices.AsSpan(0, drawn));
                if (renderer.MeasureFixtureSubmission)
                    renderer.measureDrawQuads(span, path);
                else
                    renderer.drawQuads(span, path);
                count = 0;
                return drawn / 4 * 6;
            }

            void IVertexBatch.ResetCounters() => count = 0;

            public void Dispose() => count = 0;
        }

        private sealed class BrowserFrameBuffer : IFrameBuffer
        {
            private readonly BrowserQuadRenderer renderer;
            public BrowserTexture NativeTexture { get; }
            public Texture Texture { get; }

            public RenderBufferFormat? Attachment { get; }

            public BrowserFrameBuffer(BrowserQuadRenderer renderer, TextureFilteringMode filtering, RenderBufferFormat? attachment)
            {
                this.renderer = renderer;
                NativeTexture = new BrowserTexture(renderer, Interlocked.Increment(ref renderer.nextTexture), 1, 1, filtering);
                Texture = renderer.CreateTexture(NativeTexture);
                Attachment = attachment;
            }

            public Vector2 Size
            {
                get => new Vector2(NativeTexture.Width, NativeTexture.Height);
                set => NativeTexture.Resize((int)Math.Ceiling(value.X), (int)Math.Ceiling(value.Y));
            }

            public void Bind() => renderer.BindFrameBuffer(this);
            public void Unbind() => renderer.UnbindFrameBuffer(this);

            public void Dispose()
            {
                renderer.DeleteFrameBuffer(this);
                NativeTexture.Dispose();
            }
        }

        private sealed class BrowserTexture : INativeTexture
        {
            private readonly BrowserQuadRenderer renderer;
            private readonly Queue<ITextureUpload> pending = new Queue<ITextureUpload>();
            private bool allocated;

            public BrowserTexture(BrowserQuadRenderer renderer, int id, int width, int height, TextureFilteringMode filtering)
            {
                this.renderer = renderer;
                Id = id;
                Width = width;
                Height = height;
                FilteringMode = filtering;
            }

            public int Id { get; }
            public IRenderer Renderer => renderer;
            public TextureFilteringMode FilteringMode { get; }
            public TexturePixelFormat PixelFormat => TexturePixelFormat.R8G8B8A8Float;
            public string Identifier => $"webgl:{Id}";
            public int MaxSize => renderer.graphics.MaximumTextureSize;
            public int Width { get; set; }
            public int Height { get; set; }
            public int? MipLevel { get; set; }
            public bool Available { get; private set; } = true;
            public bool BypassTextureUploadQueueing { get; set; }
            public bool UploadComplete => allocated && pending.Count == 0;
            public bool IsQueuedForUpload { get; set; }
            public ulong TotalBindCount { get; set; }
            public ulong BindCount => TotalBindCount;

            public void SetData(ITextureUpload upload)
            {
                if (Available)
                    pending.Enqueue(upload);
                else
                    upload.Dispose();
            }

            public bool Upload()
            {
                if (!Available) return false;
                bool changed = !allocated || pending.Count != 0;
                if (!allocated)
                {
                    renderer.graphics.Upload(Id, Width, Height, FilteringMode, default, default);
                    allocated = true;
                }

                while (pending.TryDequeue(out var upload))
                {
                    using (upload)
                    {
                        if (upload.Level != 0)
                            continue;

                        var bounds = upload.Bounds;
                        if (bounds.Width == 0 || bounds.Height == 0)
                            bounds = new RectangleI(0, 0, Width, Height);

                        if (upload.Data.Length >= bounds.Width * bounds.Height)
                            renderer.graphics.Upload(Id, Width, Height, FilteringMode, bounds, upload.Data);
                    }
                }

                return changed;
            }

            public void Resize(int width, int height)
            {
                width = Math.Clamp(width, 1, Math.Max(1, MaxSize));
                height = Math.Clamp(height, 1, Math.Max(1, MaxSize));
                if (width == Width && height == Height)
                    return;
                Width = width;
                Height = height;
                if (allocated)
                {
                    renderer.graphics.DeleteFrameBuffer(Id);
                    renderer.graphics.Delete(Id);
                    allocated = false;
                }
            }

            public void FlushUploads() => Upload();
            public bool Bind(int unit) => Available;
            public int GetByteSize() => Width * Height * 4;

            public void Dispose()
            {
                if (!Available) return;
                Available = false;
                while (pending.TryDequeue(out var upload))
                    upload.Dispose();
                if (allocated)
                    renderer.graphics.Delete(Id);
            }
        }
    }
}


