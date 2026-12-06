// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using osu.Framework.Allocation;
using osu.Framework.Graphics;
using osu.Framework.Graphics.Colour;
using osu.Framework.Graphics.Containers;
using osu.Framework.Graphics.Primitives;
using osu.Framework.Graphics.Rendering;
using osu.Framework.Graphics.Textures;
using osu.Framework.Graphics.Sprites;
using osu.Framework.Utils;
using osu.Game.Graphics;
using osu.Game.Graphics.Sprites;
using osu.Game.Rulesets.Judgements;
using osu.Game.Rulesets.Osu.Skinning.Default;
using osu.Game.Rulesets.Scoring;
using osuTK;
using osuTK.Graphics;

namespace osu.Game.Rulesets.Osu.Skinning.Argon
{
    public partial class ArgonJudgementPiece : TextJudgementPiece, IAnimatableJudgement
    {
        public static bool BrowserInlineExplosionCarriers { get; set; }

        private RingExplosion? ringExplosion;

        [Resolved]
        private OsuColour colours { get; set; } = null!;

        public ArgonJudgementPiece(HitResult result)
            : base(result)
        {
            AutoSizeAxes = Axes.Both;

            Origin = Anchor.Centre;
        }

        [BackgroundDependencyLoader]
        private void load()
        {
            if (Result.IsHit())
            {
                AddInternal(ringExplosion = new RingExplosion(Result)
                {
                    Colour = colours.ForHitResult(Result),
                });
            }
        }

        protected override SpriteText CreateJudgementText() =>
            new OsuSpriteText
            {
                Anchor = Anchor.Centre,
                Origin = Anchor.Centre,
                Blending = BlendingParameters.Additive,
                Spacing = new Vector2(5, 0),
                Font = OsuFont.Default.With(size: 20, weight: FontWeight.Bold),
            };

        /// <summary>
        /// Plays the default animation for this judgement piece.
        /// </summary>
        /// <remarks>
        /// The base implementation only handles fade (for all result types) and misses.
        /// Individual rulesets are recommended to implement their appropriate hit animations.
        /// </remarks>
        public virtual void PlayAnimation()
        {
            if (Result == HitResult.IgnoreMiss || Result == HitResult.LargeTickMiss)
            {
                this.RotateTo(-45);
                this.ScaleTo(1.6f);
                this.ScaleTo(1.2f, 100, Easing.In);

                this.FadeOutFromOne(400);
            }
            else if (Result.IsMiss())
            {
                this.FadeOutFromOne(800);

                this.ScaleTo(1.6f);
                this.ScaleTo(1, 100, Easing.In);

                this.MoveTo(Vector2.Zero);
                this.MoveToOffset(new Vector2(0, 100), 800, Easing.InQuint);

                this.RotateTo(0);
                this.RotateTo(40, 800, Easing.InQuint);
            }
            else
            {
                this.FadeOutFromOne(800);

                JudgementText
                    .FadeInFromZero(300, Easing.OutQuint)
                    .ScaleTo(Vector2.One)
                    .ScaleTo(new Vector2(1.2f), 1800, Easing.OutQuint);
            }

            ringExplosion?.PlayAnimation();
        }

        public Drawable? GetAboveHitObjectsProxiedContent() => JudgementText.CreateProxy();

        private sealed partial class InlineBrowserExplosionRing : RingPiece
        {
            private Texture whitePixel = null!;

            public InlineBrowserExplosionRing(float thickness)
                : base(thickness, false)
            {
            }

            [BackgroundDependencyLoader]
            private void load(IRenderer renderer)
            {
                whitePixel = renderer.WhitePixel;
            }

            protected override DrawNode CreateDrawNode() => new InlineBrowserExplosionRingDrawNode(this);

            private sealed class InlineBrowserExplosionRingDrawNode : CompositeDrawableDrawNode
            {
                private readonly Action<IRenderer> drawCarrier;
                private Texture texture = null!;
                private Quad carrierQuad;
                private RectangleF carrierTextureCoords;
                private ColourInfo carrierColour;
                private bool carrierHasArea;

                public InlineBrowserExplosionRingDrawNode(InlineBrowserExplosionRing source)
                    : base(source)
                {
                    drawCarrier = blit;
                }

                public override void ApplyState()
                {
                    base.ApplyState();
                    var ring = (InlineBrowserExplosionRing)Source;
                    texture = ring.whitePixel;
                    RectangleF rect = ring.DrawRectangle;
                    carrierHasArea = rect.Width != 0 && rect.Height != 0;
                    if (!carrierHasArea)
                        return;

                    // The original Box is unpadded, identity-transformed, fills both
                    // axes, and has zero EdgeSmoothness. Its matrix and rectangle
                    // therefore match the ring, without traversing a child drawable.
                    carrierQuad = ring.ScreenSpaceDrawQuad;
                    carrierTextureCoords = rect.RelativeIn(rect) * new Vector2(texture.DisplayWidth, texture.DisplayHeight);
                    carrierColour = DrawColourInfo.Colour;
                    ColourInfo clearWhite = ColourInfo.SingleColour(Color4.White).MultiplyAlpha(0);

                    if (carrierColour.HasSingleColour)
                        carrierColour.ApplyChild(clearWhite);
                    else
                    {
                        // Preserve the framework's exact gradient interpolation order.
                        Quad interp = Quad.FromRectangle(rect) * (DrawInfo.Matrix * DrawInfo.MatrixInverse);
                        Vector2 size = ring.DrawSize;
                        carrierColour.ApplyChild(clearWhite, new Quad(
                            Vector2.Divide(interp.TopLeft, size),
                            Vector2.Divide(interp.TopRight, size),
                            Vector2.Divide(interp.BottomLeft, size),
                            Vector2.Divide(interp.BottomRight, size)));
                    }
                }

                protected override void Draw(IRenderer renderer) => DrawSingleBorderCarrier(renderer, drawCarrier);

                private void blit(IRenderer renderer)
                {
                    renderer.SetBlend(DrawColourInfo.Blending);
                    if (!carrierHasArea || !texture.Available)
                        return;

                    // Same shader as Box (TEXTURE_2/TEXTURE), no blend inflation.
                    Shader.Bind();
                    renderer.DrawQuad(texture, carrierQuad, carrierColour, textureCoords: carrierTextureCoords);
                    Shader.Unbind();
                }
            }
        }

        // Synthetic poses in the normal browser renderer; no input, replay or RNG.
        public sealed partial class BrowserCarrierParity : CompositeDrawable
        {
            private readonly RingPiece[,] rings = new RingPiece[2, 3];
            private readonly Container[,] blendRoots = new Container[2, 3];

            public BrowserCarrierParity()
            {
                Anchor = Origin = Anchor.Centre;
                Size = new Vector2(384, 144);
                AddInternal(new osu.Framework.Graphics.Shapes.Box
                {
                    RelativeSizeAxes = Axes.Both,
                    Colour = new Color4(11, 18, 30, 255),
                });

                foreach (float x in new[] { -180f, 180f })
                foreach (float y in new[] { -60f, 60f })
                {
                    AddInternal(new osu.Framework.Graphics.Shapes.Box
                    {
                        Anchor = Anchor.Centre,
                        Origin = Anchor.Centre,
                        Position = new Vector2(x, y),
                        Size = new Vector2(8),
                        Colour = new Color4(255, 0, 255, 255),
                    });
                }

                for (int panel = 0; panel < 3; panel++)
                {
                    var clip = new Container
                    {
                        Anchor = Anchor.Centre,
                        Origin = Anchor.Centre,
                        X = (panel - 1) * 124,
                        Size = new Vector2(106, 98),
                        Masking = true,
                        CornerRadius = 11,
                    };
                    clip.Add(new osu.Framework.Graphics.Shapes.Box
                    {
                        RelativeSizeAxes = Axes.Both,
                        Colour = ColourInfo.GradientHorizontal(new Color4(12, 21, 33, 255), new Color4(51, 76, 80, 255)),
                    });
                    clip.Add(new osu.Framework.Graphics.Shapes.Box
                    {
                        RelativeSizeAxes = Axes.Both,
                        RelativePositionAxes = Axes.Both,
                        Size = new Vector2(0.62f, 0.58f),
                        Position = new Vector2(0.32f, 0.33f),
                        Colour = new Color4(100, 34, 57, 255),
                    });
                    AddInternal(clip);

                    for (int version = 0; version < 2; version++)
                    {
                        var ring = version == 0 ? new RingPiece(4) : new InlineBrowserExplosionRing(4);
                        ring.Size = new Vector2(panel == 0 ? 9 : 14);
                        ring.Colour = panel != 1
                            ? ColourInfo.SingleColour(new Color4(94, 194, 237, 255))
                            : ColourInfo.GradientVertical(new Color4(237, 107, 154, 255), new Color4(81, 158, 238, 255));
                        var blendRoot = new Container
                        {
                            RelativeSizeAxes = Axes.Both,
                            Blending = BlendingParameters.Additive,
                            Child = ring,
                        };
                        rings[version, panel] = ring;
                        blendRoots[version, panel] = blendRoot;
                        clip.Add(blendRoot);
                    }
                }

                Select(-1);
            }

            // -1 is the background control; 0..5 alternate reference/candidate across three fixed phases.
            public void Select(int state)
            {
                float phase = Math.Max(0, state / 2);
                for (int version = 0; version < 2; version++)
                {
                    for (int panel = 0; panel < 3; panel++)
                    {
                        blendRoots[version, panel].Alpha = state >= 0 && state % 2 == version
                            ? phase switch { 0 => 1, 1 => 0.43f, _ => 0.12f }
                            : 0;
                        rings[version, panel].Position = new Vector2(
                            (panel == 2 ? 48.375f : -18.375f) + phase * 3.125f,
                            (panel - 1) * 9.625f + phase * 1.375f);
                        rings[version, panel].Rotation = phase * 17.625f;
                    }
                }
            }
        }

        private partial class RingExplosion : CompositeDrawable
        {
            private readonly float travel = 52;

            public RingExplosion(HitResult result)
            {
                const float thickness = 4;

                const float small_size = 9;
                const float large_size = 14;

                Anchor = Anchor.Centre;
                Origin = Anchor.Centre;

                Blending = BlendingParameters.Additive;

                int countSmall = 0;
                int countLarge = 0;

                switch (result)
                {
                    case HitResult.Meh:
                        countSmall = 3;
                        travel *= 0.3f;
                        break;

                    case HitResult.Ok:
                    case HitResult.Good:
                        countSmall = 4;
                        travel *= 0.6f;
                        break;

                    case HitResult.Great:
                    case HitResult.Perfect:
                        countSmall = 4;
                        countLarge = 4;
                        break;
                }

                for (int i = 0; i < countSmall; i++)
                {
                    addRing(small_size);
                }

                for (int i = 0; i < countLarge; i++)
                {
                    addRing(large_size);
                }

                void addRing(float size)
                {
                    bool inline = OperatingSystem.IsBrowser() && BrowserInlineExplosionCarriers;
                    RingPiece ring = inline ? new InlineBrowserExplosionRing(thickness) : new RingPiece(thickness);
                    ring.Size = new Vector2(size);
                    if (BrowserDrawableCostProbe.Enabled)
                        BrowserDrawableCostProbe.MarkExplosionRing(ring, inline ? null : ring.Child);
                    AddInternal(ring);
                }
            }

            public void PlayAnimation()
            {
                foreach (var c in InternalChildren)
                {
                    const float start_position_ratio = 0.3f;

                    float direction = RNG.NextSingle(0, 360);
                    float distance = RNG.NextSingle(travel / 2, travel);

                    c.MoveTo(new Vector2(
                        MathF.Cos(direction) * distance * start_position_ratio,
                        MathF.Sin(direction) * distance * start_position_ratio
                    ));

                    c.MoveTo(new Vector2(
                        MathF.Cos(direction) * distance,
                        MathF.Sin(direction) * distance
                    ), 600, Easing.OutQuint);
                }

                this.FadeOutFromOne(1000, Easing.OutQuint);
            }
        }
    }
}
