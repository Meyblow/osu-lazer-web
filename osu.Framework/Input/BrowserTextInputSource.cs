// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using osu.Framework.Graphics.Primitives;

namespace osu.Framework.Input
{
    internal sealed class BrowserTextInputSource : TextInputSource
    {
        public bool Active { get; private set; }

        public RectangleF Caret { get; private set; }

        public override void SetImeRectangle(RectangleF rectangle) => Caret = rectangle;

        protected override void ActivateTextInput(TextInputProperties properties) => Active = true;

        protected override void DeactivateTextInput()
        {
            Active = false;
            ResetIme();
        }

        public void Input(string value)
        {
            if (Active && value.Length != 0)
                TriggerTextInput(value);
        }

        public void Composition(string value)
        {
            if (Active)
                TriggerImeComposition(value, value.Length, 0);
        }

        public void Commit(string value)
        {
            if (!Active) return;
            if (value.Length == 0) TriggerImeComposition(string.Empty, 0, 0);
            else TriggerImeResult(value);
        }
    }
}