// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using osu.Framework.Graphics.Shaders;

namespace osu.Framework.Graphics.Rendering.Browser
{
    internal sealed class BrowserShaderPart : IShaderPart
    {
        public readonly string Name;

        public BrowserShaderPart(string name) => Name = name;

        public void Dispose()
        {
        }
    }

    internal sealed class BrowserShader : IShader
    {
        private readonly BrowserQuadRenderer renderer;
        private readonly Dictionary<string, BrowserUniformBuffer> blocks = new Dictionary<string, BrowserUniformBuffer>(StringComparer.Ordinal);
        public string EffectName { get; }
        private readonly string? effectBlock;
        public bool IsLoaded => true;
        public bool IsBound { get; private set; }

        public BrowserShader(BrowserQuadRenderer renderer, string fragment)
        {
            this.renderer = renderer;
            (EffectName, effectBlock) = fragment switch
            {
                "sh_Blur.fs" => ("blur", "m_BlurParameters"),
                "sh_Grayscale.fs" => ("grayscale", "m_GrayscaleParameters"),
                "sh_LogoAnimation.fs" => ("logo-animation", "m_AnimationData"),
                "sh_TriangleBorder.fs" => ("triangle-border", "m_BorderData"),
                "sh_ArgonBarPath.fs" => ("argon-health", "m_ArgonBarPathParameters"),
                "sh_ArgonBarPathBackground.fs" => ("argon-health-background", "m_ArgonBarPathBackgroundParameters"),
                "sh_PathPrepass.fs" => ("path-prepass", "m_PathParameters"),
                "sh_Path.fs" => ("path-composite", "m_PathTextureParameters"),
                "sh_CircularProgress.fs" => ("circular-progress", "m_CircularProgressParameters"),
                _ => (string.Empty, null),
            };
        }

        public void Bind()
        {
            if (IsBound) return;
            renderer.BindShader(this);
            IsBound = true;
        }

        public void Unbind()
        {
            if (!IsBound) return;
            renderer.FlushCurrentBatch(null);
            IsBound = false;
            renderer.UnbindShader(this);
        }

        public void BindUniformBlock(string blockName, IUniformBuffer buffer)
        {
            if (buffer is not BrowserUniformBuffer browserBuffer) return;
            if (blocks.TryGetValue(blockName, out var current) && current == buffer) return;
            if (IsBound) renderer.FlushCurrentBatch(null);
            blocks[blockName] = browserBuffer;
        }

        internal bool IsUsing(BrowserUniformBuffer buffer) =>
            IsBound && effectBlock != null && blocks.TryGetValue(effectBlock, out var bound) && bound == buffer;

        internal ReadOnlySpan<byte> EffectUniforms =>
            effectBlock != null && blocks.TryGetValue(effectBlock, out var buffer) ? buffer.Bytes : default;

        public void Dispose()
        {
            blocks.Clear();
        }
    }

    internal abstract class BrowserUniformBuffer : IUniformBuffer
    {
        public abstract ReadOnlySpan<byte> Bytes { get; }
        public abstract void Dispose();
    }

    internal sealed class BrowserUniformBuffer<T> : BrowserUniformBuffer, IUniformBuffer<T>
        where T : unmanaged, IEquatable<T>
    {
        private readonly BrowserQuadRenderer renderer;
        private readonly T[] storage = new T[1];

        public BrowserUniformBuffer(BrowserQuadRenderer renderer) => this.renderer = renderer;

        public T Data
        {
            get => storage[0];
            set
            {
                if (storage[0].Equals(value)) return;
                renderer.FlushBufferIfActive(this);
                storage[0] = value;
            }
        }

        public override ReadOnlySpan<byte> Bytes => MemoryMarshal.AsBytes(storage.AsSpan());

        public override void Dispose()
        {
        }
    }
}
