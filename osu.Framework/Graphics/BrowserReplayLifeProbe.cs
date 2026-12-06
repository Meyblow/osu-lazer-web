namespace osu.Framework.Graphics
{
    // One browser update thread, enabled only around the offline replay trace.
    public static class BrowserReplayLifeProbe
    {
        internal static bool Active { get; private set; }
        public static int Entered { get; private set; }
        public static int Exited { get; private set; }

        public static void BeginFrame()
        {
            Entered = Exited = 0;
            Active = true;
        }

        public static void EndFrame() => Active = false;

        internal static void Record(bool alive)
        {
            if (alive)
                Entered++;
            else
                Exited++;
        }
    }
}
