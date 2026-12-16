using System;
using System.Collections.Generic;
using Bounds = Locator.Bounds;

static class LocatorChecks
{
    static void Check(bool ok, string label)
    {
        if (!ok) throw new Exception(label);
    }

    static Bounds Box(int x, int y, int width, int height)
    {
        return new Bounds { left = x, top = y, right = x + width, bottom = y + height };
    }

    static void Windows()
    {
        const string family = "OpenAI.Codex_2p2nqsd0c76g0", cls = "Chrome_WidgetWin_1";
        Check(Locator.IsCodex(family, "ChatGPT.exe", cls), "Store desktop");
        Check(Locator.IsCodex(family, "codex.exe", cls), "Store Codex");
        Check(!Locator.IsCodex("OpenAI.Codex_fake", "ChatGPT.exe", cls), "lookalike family");
        Check(!Locator.IsCodex(family, "helper.exe", cls), "unrelated executable");
        Check(!Locator.IsCodex(family, "codex.exe", "ConsoleWindowClass"), "terminal");
        var b = Box(-1800, -120, 1600, 900);
        Check(Locator.Valid(b, 144), "negative coordinates");
        Check(!Locator.Valid(Box(0, 0, 0, 450), 96), "empty");
        Check(!Locator.Valid(Box(0, 0, 400, -1), 96), "inverted");
        Check(!Locator.Valid(new Bounds {left = int.MinValue, right = int.MaxValue, bottom = 900}, 96), "overflow");
        Check(!Locator.Valid(b, 0), "invalid DPI");

        var a = new Locator.Frame { hwnd = (IntPtr)31, pid = 7, dpi = 144, bounds = b };
        var other = new Locator.Frame { hwnd = (IntPtr)32, pid = 7, dpi = 144, bounds = b };
        Check(!a.Same(other) && !Locator.Fresh(a, other, 10), "same process, separate windows");
        other.hwnd = a.hwnd;
        Check(a.Same(other) && !Locator.Fresh(a, other, 10), "same window, new activation");
        other.dpi = 192;
        Check(!a.Same(other), "DPI change");
        Check(Locator.Fresh(a, a, 500) && !Locator.Fresh(a, a, 1300), "expired UIA");
        Check(Locator.Encode(null, new UiProbe.Result { binding = "stale" }) == "{\"visible\":false}", "focus loss");
        Check(Locator.Encode(a, null).Contains("\"binding\":null"), "window only");
    }

    static void Activation()
    {
        var follower = new Locator.Follower();
        var a = new Locator.Frame { hwnd = (IntPtr)41, pid = 10 };
        var b = new Locator.Frame { hwnd = (IntPtr)42, pid = 11 };
        Check(follower.Select(null, h => a) == null, "no cold background selection");
        Check(follower.Select(a, h => b) == a, "select foreground");
        Check(follower.Select(null, h => null) == null, "minimized target");
        var restored = follower.Select(null, h => new Locator.Frame { hwnd = h, pid = 10 });
        Check(restored != null && restored.background && restored.hwnd == a.hwnd, "restore verified target");
        Check(follower.Select(b, h => a) == b, "switch windows");
        Check(follower.Select(null, h => new Locator.Frame { hwnd = h, pid = 77 }) == null, "reject reused handle");
        Check(follower.Select(null, h => b) == null, "forget replaced process");
        var background = Locator.Track(new Locator.Frame { hwnd = (IntPtr)42, pid = 11, background = true });
        Check(!Locator.Fresh(Locator.Track(b), background, 80), "a background sample cannot authorize reactivation");
        var initial = Locator.Track(new Locator.Frame { hwnd = (IntPtr)31, pid = 7 });
        var other = new Locator.Frame { hwnd = (IntPtr)32, pid = 7 };
        var returned = new Locator.Frame { hwnd = (IntPtr)31, pid = 7 };
        int reads = 0;
        Func<string> label = () => { reads++; return "fixture"; };
        var stale = UiProbe.ReadLabels(() => Locator.StillActive(initial, () => other), label, label);
        Check(stale == null && reads == 0, "live foreground changed before poll");
        var live = initial;
        stale = UiProbe.ReadLabels(() => Locator.StillActive(initial, () => live),
            () => { live = other; return label(); }, label);
        Check(stale == null && reads == 1, "switch after title must skip project");

        int polls = 0;
        Locator.WaitForSample(() => ++polls == 1 ? other : returned, ms => {
            Check(ms > 0 && ms <= 100, "once poll interval");
            return polls == 1;
        });
        Check(polls == 2 && !Locator.Fresh(Locator.Track(returned), initial, 200), "once A to B to A");
        stale = UiProbe.ReadLabels(() => Locator.StillActive(initial, () => returned), label, label);
        Check(stale == null && reads == 1, "replaced activation cannot read labels");
        Check(UiProbe.ReadLabels(() => Locator.StillActive(returned, () => returned), label, label) != null &&
            reads == 3, "fresh activation");
    }

    static void CollapsedHeader()
    {
        var frame = Box(0, 0, 840, 1657);
        Check(UiProbe.HeaderArea(frame, Box(62, 63, 694, 81), 1.75), "collapsed header");
        Check(!UiProbe.HeaderArea(frame, Box(62, 763, 694, 81), 1.75), "not a conversation toolbar");
        Check(!UiProbe.HeaderArea(frame, Box(430, 63, 390, 81), 1.75), "not a sidebar layout");
        Func<string> title = () => "A sample";
        Func<bool> active = () => true;
        Func<string> project = () => "Folder";
        var sidebar = UiProbe.ReadLabels(active, title, project, title);
        Check(sidebar.GetType().GetProperty("pageVerified") != null, "stable sidebar matches document");
        var mismatch = UiProbe.ReadLabels(active, title, project, () => "Other");
        Check(mismatch.GetType().GetProperty("pageVerified") == null, "different page cannot confirm a move");
        int pages = 0;
        Check(UiProbe.ReadLabels(active, title, project, () => ++pages == 1 ? title() : "new") == null,
            "navigation during sidebar verification");
        var value = UiProbe.ReadHeader(active, title, () => " A  sample ");
        Check(value == UiProbe.Digest("A sample"), "two matching titles");
        Check(UiProbe.ReadHeader(active, title, () => "other") == null, "header mismatch");
        Check(UiProbe.ReadHeader(active, () => "", () => "") == null, "empty pair");
        int reads = 0;
        Check(UiProbe.ReadHeader(active, () => ++reads == 1 ? "A sample" : "changed", title) == null,
            "document changed mid-sample");
        reads = 0;
        Check(UiProbe.ReadHeader(() => false, () => { reads++; return "a"; }, title) == null &&
            reads == 0, "lost focus before header");
    }

    static void AuxiliaryPanels()
    {
        const int Group = 50026, Document = 50030;
        var frame = Box(-2349, 0, 2349, 1819);
        const double scale = 1.75;
        Check(UiProbe.Classify(Document, false, frame, frame, scale) == UiProbe.Part.Container,
            "top-level desktop document");
        Check(UiProbe.Classify(Group, true, frame, Box(-2349, 62, 579, 1758), scale) == UiProbe.Part.Sidebar,
            "project sidebar reaches the composer baseline");
        Check(UiProbe.Classify(Group, true, frame, Box(-1560, 1621, 1290, 172), scale) == UiProbe.Part.Footer,
            "composer stays eligible with a sidebar");
        Check(UiProbe.Classify(Group, true, frame, Box(-2349, 0, 794, 1591), scale) == UiProbe.Part.Ignore,
            "detached left panel ending above the composer must not claim the sidebar");
        Check(UiProbe.Classify(Document, true, frame, Box(-2349, 0, 2240, 1260), scale) == UiProbe.Part.Ignore,
            "embedded browser document must not contribute another selection");
        Check(UiProbe.Classify(Document, true, frame, frame, scale) == UiProbe.Part.Ignore,
            "even a maximized nested document cannot supply a second toolbar");
        Check(UiProbe.Classify(Group, true, frame, Box(-2349, 0, 960, 95), scale) == UiProbe.Part.Container,
            "short left header wrapper remains traversable when the sidebar is collapsed");
        var small = Box(0, 0, 1000, 750);
        Check(UiProbe.Classify(Group, true, small, Box(0, 32, 260, 690), 1) == UiProbe.Part.Sidebar,
            "sidebar can end slightly above the window edge");
        Check(UiProbe.Classify(Group, true, small, Box(0, 32, 260, 560), 1) == UiProbe.Part.Ignore,
            "auxiliary panel at 100 percent scaling");
        object app = new object(), other = new object();
        Check(UiProbe.MatchesComposer(1, app, app), "same document");
        Check(!UiProbe.MatchesComposer(1, app, other), "reject cross-document binding");
        Check(!UiProbe.MatchesComposer(1, null, null), "unknown owner");
        Check(!UiProbe.MatchesComposer(2, app, app), "competing composers");
        Check(UiProbe.MatchesComposer(0, null, app), "manual positioning without an anchor");
    }

    static void Footer()
    {
        var frame = Box(0, 0, 1200, 800);
        var input = Box(100, 684, 1000, 100);
        var controls = new List<Bounds> {
            Box(108, 748, 28, 28), Box(136, 748, 90, 28), Box(840, 754, 16, 16),
            Box(860, 748, 130, 28), Box(1000, 748, 28, 28), Box(1060, 748, 28, 28)
        };
        var gap = UiProbe.Gap(frame, input, controls, 2, 1);
        Check(UiProbe.Visible(frame, input, 0) && !UiProbe.Visible(frame, input, 1), "hidden toolbar");
        Check(!UiProbe.Visible(input, controls[2], 1), "hidden indicator");
        Check(!UiProbe.Visible(input, controls[1], 1), "hidden adjacent button");
        Check(!UiProbe.Visible(input, Box(99, 748, 28, 28), 0), "partially clipped button");
        Check(!UiProbe.Visible(frame, Box(-1, 684, 1000, 100), 0), "partially clipped toolbar");
        Check(gap.HasValue && gap.Value.left == 234 && gap.Value.right == 832 &&
            gap.Value.top == 748 && gap.Value.bottom == 776, "safe padding");
        Check(!UiProbe.Gap(frame, input, controls, -1, 1).HasValue, "missing indicator");
        controls[2] = Box(840, 700, 16, 16);
        Check(!UiProbe.Gap(frame, input, controls, 2, 1).HasValue, "wrong row");
        controls[2] = Box(270, 754, 16, 16);
        Check(!UiProbe.Gap(frame, input, controls, 2, 1).HasValue, "insufficient space");
        controls[2] = Box(220, 754, 16, 16);
        Check(!UiProbe.Gap(frame, input, controls, 2, 1).HasValue, "overlap");
    }

    static void RoundedFooter()
    {
        // At 175% zoom two touching buttons have outward-rounded UIA edges
        // at x=688 and x=687. The usable space starts well after both.
        var frame = Box(0, 0, 2113, 1668);
        var input = Box(624, 1470, 1289, 172);
        var controls = new List<Bounds> {
            Box(638, 1579, 50, 49), Box(687, 1579, 115, 49), Box(1487, 1589, 29, 29),
            Box(1522, 1579, 251, 49), Box(1786, 1579, 50, 49), Box(1849, 1579, 50, 49)
        };
        var gap = UiProbe.Gap(frame, input, controls, 2, 1.75);
        Check(gap.HasValue && gap.Value.left == 816 && gap.Value.right == 1473 &&
            gap.Value.top == 1579 && gap.Value.bottom == 1628, "rounded button edges must preserve the padded gap");
        controls[4] = Box(1772, 1579, 50, 49);
        Check(UiProbe.Gap(frame, input, controls, 2, 1.75).HasValue, "right-side rounding");
        controls[4] = Box(1771, 1579, 50, 49);
        Check(!UiProbe.Gap(frame, input, controls, 2, 1.75).HasValue, "real overlap is unsafe");
        controls[4] = Box(1786, 1579, 50, 49);
        controls[2] = Box(970, 1589, 29, 29);
        var compact = UiProbe.Gap(frame, input, controls, 2, 1.75);
        Check(compact.HasValue && compact.Value.left == 816 && compact.Value.right == 956,
            "compact strip fits inside an 80 DIP gap after padding");
        controls[2] = Box(969, 1589, 29, 29);
        Check(!UiProbe.Gap(frame, input, controls, 2, 1.75).HasValue, "do not relax minimum usable width");
    }

    static UiProbe.FooterItem Control(int kind, int x, int y, int width, int height, int hidden = 0)
    {
        return new UiProbe.FooterItem { kind = kind, box = Box(x, y, width, height), offscreen = hidden };
    }

    static void LegacyComposer()
    {
        const int Edit = 50004, Button = 50000;
        var frame = Box(0, 0, 1984, 1600);
        var input = Box(560, 1400, 1289, 172);
        var items = new List<UiProbe.FooterItem> {
            Control(Edit, 581, 1425, 1246, 70),
            Control(Button, 574, 1509, 50, 49), Control(Button, 623, 1509, 115, 49),
            Control(Button, 1479, 1509, 230, 49), Control(Button, 1722, 1509, 50, 49),
            Control(Button, 1785, 1509, 50, 49)
        };
        Func<Bounds?> locate = () => UiProbe.ComposerGap(frame, input, items, 1.75);
        var gap = locate();
        Check(gap.HasValue && gap.Value.left == 752 && gap.Value.right == 1465, "verified button-only composer");
        items[3] = Control(Button, 1479, 1509, 230, 49, 1);
        Check(!locate().HasValue, "hidden selector");
        items[3] = Control(Button, 1479, 1509, 49, 49);
        Check(!locate().HasValue, "not a model selector");
        items[3] = Control(Button, 1479, 1509, 230, 49);
        items[0] = Control(Edit, 581, 1425, 1246, 111);
        Check(!locate().HasValue, "editor overlaps actions");
        items[0] = Control(Edit, 581, 1425, 1246, 70);
        items.Insert(3, Control(Button, 820, 1509, 49, 49));
        Check(!locate().HasValue, "extra action in gap");
        items.RemoveAt(3);
        items.RemoveAt(4);
        Check(!locate().HasValue, "missing right button");
    }

    static void AttachmentComposer()
    {
        const int Edit = 50004, Image = 50006, Button = 50000;
        var frame = Box(0, 0, 1984, 1600);
        var input = Box(560, 1173, 1288, 399);
        var items = new List<UiProbe.FooterItem> {
            Control(Edit, 581, 1425, 1246, 70),
            Control(Button, 574, 1509, 49, 49), Control(Button, 623, 1509, 114, 49),
            Control(Image, 1423, 1519, 29, 29), Control(Button, 1458, 1509, 250, 49),
            Control(Button, 1722, 1509, 49, 49), Control(Button, 1785, 1509, 49, 49)
        };
        Func<Bounds?> locate = () => UiProbe.ComposerGap(frame, input, items, 1.75);
        var plain = UiProbe.ComposerGap(frame, Box(560, 1400, 1288, 172), items, 1.75);
        Check(plain.HasValue && plain.Value.left == 751 && plain.Value.right == 1409, "plain toolbar");
        items.Insert(0, Control(Button, 581, 1194, 214, 214));
        Check(plain.Equals(locate()), "attachment above editor must preserve the original gap");
        items.Insert(1, Control(Button, 809, 1194, 214, 214));
        Check(plain.Equals(locate()), "multiple thumbnails");
        items.Insert(0, Control(50026, 560, 768, 1288, 391));
        Check(!locate().HasValue, "question parent is not a toolbar");
        items.RemoveAt(0);
        items[0] = Control(Button, 581, 1194, 214, 214, 1);
        Check(!locate().HasValue, "unverified hidden prefix");
        items[0] = Control(Button, 581, 1225, 214, 214);
        Check(!locate().HasValue, "overlaps editor");
        items[0] = Control(Button, 809, 1510, 90, 48);
        Check(!locate().HasValue, "overlaps toolbar");
        items.RemoveAt(0);
        items.RemoveAt(4);
        Check(!locate().HasValue, "no native indicator");
        items.Clear();
        items.Add(Control(Button, 581, 1194, 214, 214));
        Check(!locate().HasValue, "no composer");
        // A standalone follow-up can replace the entire toolbar with an
        // answer field. Its blank-looking edit area must remain unobstructed.
        var question = new[] {
            Control(Button, 574, 1509, 49, 49), Control(Edit, 631, 1502, 1006, 63),
            Control(50026, 1645, 1509, 49, 49), Control(Button, 1722, 1509, 49, 49),
            Control(Button, 1785, 1509, 49, 49)
        };
        Check(!UiProbe.ComposerGap(frame, Box(560, 1495, 1288, 77), question, 1.75).HasValue,
            "do not cover the follow-up edit field");
    }

    static void Main(string[] args)
    {
        if (args.Length != 0) { Locator.Run(args[0] == "--once", delegate { return null; }); return; }
        Windows();
        Activation();
        CollapsedHeader();
        AuxiliaryPanels();
        Footer();
        RoundedFooter();
        LegacyComposer();
        AttachmentComposer();
        Check(UiProbe.Current("level=1;current=page;other=false"), "current");
        Check(!UiProbe.Current("notcurrent=page;current=false"), "not current");
        Check(UiProbe.Unique(1, 1) && !UiProbe.Unique(2, 1) && !UiProbe.Unique(1, 2) &&
            !UiProbe.Unique(1, 0), "ambiguous selection");
        Check(UiProbe.Digest(" ") == null, "empty label");
        Console.WriteLine(UiProbe.Digest("  Cafe\u0301\t \n TEST  "));
    }
}
