// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using osu.Framework.Input;
using osu.Framework.Input.Handlers;
using osu.Framework.Input.StateChanges;
using osuTK;
using osuTK.Input;

namespace osu.Framework.Platform
{
    internal sealed class BrowserInputHandler : InputHandler
    {
        private readonly HashSet<Key> keys = new HashSet<Key>();
        private readonly HashSet<MouseButton> buttons = new HashSet<MouseButton>();

        private readonly Dictionary<int, Touch> touches = new Dictionary<int, Touch>();
        private readonly bool[] usedTouchSources = new bool[(int)TouchSource.PenTouch + 1];

        public override bool IsActive => Enabled.Value && !IsDisposed;
        public double LastTimestamp { get; private set; }

        public void Move(double x, double y, double timestamp)
        {
            if (!IsActive) return;
            LastTimestamp = timestamp;
            PendingInputs.Enqueue(new MousePositionAbsoluteInput { Position = new Vector2((float)x, (float)y) });
        }

        public void Scroll(double x, double y, bool precise, double timestamp)
        {
            if (!IsActive) return;
            LastTimestamp = timestamp;
            PendingInputs.Enqueue(new MouseScrollRelativeInput
            {
                Delta = new Vector2((float)x, (float)y),
                IsPrecise = precise,
            });
        }

        public void Button(int id, bool down, double timestamp)
        {
            if (!IsActive) return;
            var button = id switch
            {
                0 => MouseButton.Left,
                1 => MouseButton.Middle,
                2 => MouseButton.Right,
                3 => MouseButton.Button1,
                4 => MouseButton.Button2,
                _ => MouseButton.LastButton,
            };

            if (button == MouseButton.LastButton)
                return;

            if (down ? buttons.Add(button) : buttons.Remove(button))
            {
                LastTimestamp = timestamp;
                PendingInputs.Enqueue(new MouseButtonInput(button, down));
            }
        }

        public void Keyboard(string code, bool down, double timestamp)
        {
            if (!IsActive) return;
            var key = code switch
            {
                "ArrowLeft" => Key.Left,
                "ArrowRight" => Key.Right,
                "ArrowUp" => Key.Up,
                "ArrowDown" => Key.Down,
                "Space" => Key.Space,
                "Enter" => Key.Enter,
                "Escape" => Key.Escape,
                "Tab" => Key.Tab,
                "Backspace" => Key.BackSpace,
                "Delete" => Key.Delete,
                "Insert" => Key.Insert,
                "Home" => Key.Home,
                "End" => Key.End,
                "PageUp" => Key.PageUp,
                "PageDown" => Key.PageDown,
                "Backquote" => Key.Grave,
                "Minus" => Key.Minus,
                "Equal" => Key.Plus,
                "BracketLeft" => Key.BracketLeft,
                "BracketRight" => Key.BracketRight,
                "Backslash" => Key.BackSlash,
                "IntlBackslash" => Key.NonUSBackSlash,
                "Semicolon" => Key.Semicolon,
                "Quote" => Key.Quote,
                "Comma" => Key.Comma,
                "Period" => Key.Period,
                "Slash" => Key.Slash,
                "CapsLock" => Key.CapsLock,
                "NumLock" => Key.NumLock,
                "ScrollLock" => Key.ScrollLock,
                "PrintScreen" => Key.PrintScreen,
                "Pause" => Key.Pause,
                "NumpadAdd" => Key.KeypadAdd,
                "NumpadSubtract" => Key.KeypadSubtract,
                "NumpadMultiply" => Key.KeypadMultiply,
                "NumpadDivide" => Key.KeypadDivide,
                "NumpadDecimal" => Key.KeypadDecimal,
                "NumpadEnter" => Key.KeypadEnter,
                "ShiftLeft" => Key.ShiftLeft,
                "ShiftRight" => Key.ShiftRight,
                "ControlLeft" => Key.ControlLeft,
                "ControlRight" => Key.ControlRight,
                "AltLeft" => Key.AltLeft,
                "AltRight" => Key.AltRight,
                _ when code.Length == 4 && code.StartsWith("Key", StringComparison.Ordinal)
                    && code[3] is >= 'A' and <= 'Z' => (Key)((int)Key.A + code[3]-'A'),
                _ when code.Length == 6 && code.StartsWith("Digit", StringComparison.Ordinal)
                    && code[5] is >= '0' and <= '9' => (Key)((int)Key.Number0 + code[5]-'0'),
                _ when code.Length == 7 && code.StartsWith("Numpad", StringComparison.Ordinal)
                    && code[6] is >= '0' and <= '9' => (Key)((int)Key.Keypad0 + code[6]-'0'),
                _ when code.Length == 2 && code[0] == 'F' && code[1] is >= '1' and <= '9'
                    => (Key)((int)Key.F1 + code[1]-'1'),
                _ when code.Length == 3 && code[0] == 'F' && code[1] is >= '1' and <= '2' && code[2] is >= '0' and <= '9'
                    && (code[1] == '1' || code[2] <= '4') => (Key)((int)Key.F10 + 10 * (code[1]-'1') + code[2]-'0'),
                _ => Key.Unknown,
            };

            if (key == Key.Unknown)
                return;

            if (down ? keys.Add(key) : keys.Remove(key))
            {
                LastTimestamp = timestamp;
                PendingInputs.Enqueue(new KeyboardKeyInput(key, down));
            }
        }

        public void Contact(int pointerId, double x, double y, int phase, bool pen, double timestamp)
        {
            if (!IsActive || phase is < 0 or > 2) return;

            if (!touches.TryGetValue(pointerId, out var touch))
            {
                if (phase != 0) return;

                int slot = pen ? (int)TouchSource.PenTouch : Array.FindIndex(usedTouchSources, 0, (int)TouchSource.PenTouch, used => !used);
                if (slot < 0 || usedTouchSources[slot]) return;

                usedTouchSources[slot] = true;
                touch = new Touch((TouchSource)slot, default);
            }
            else if (phase == 0) return;

            LastTimestamp = timestamp;
            var position = phase == 2 ? touch.Position : new Vector2((float)x, (float)y);
            var next = new Touch(touch.Source, position);
            PendingInputs.Enqueue(new TouchInput(next, phase != 2));
            if (phase == 2)
            {
                touches.Remove(pointerId);
                usedTouchSources[(int)touch.Source] = false;
            }
            else touches[pointerId] = next;
        }

        public void Release()
        {
            foreach (var touch in touches.Values)
                PendingInputs.Enqueue(new TouchInput(touch, false));
            touches.Clear();
            Array.Clear(usedTouchSources);
            foreach (var key in keys)
                PendingInputs.Enqueue(new KeyboardKeyInput(key, false));
            foreach (var button in buttons)
                PendingInputs.Enqueue(new MouseButtonInput(button, false));
            keys.Clear();
            buttons.Clear();
        }
    }
}

