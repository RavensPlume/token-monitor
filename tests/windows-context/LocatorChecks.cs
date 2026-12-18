using System;
using System.Collections.Generic;
using System.Runtime.Remoting.Messaging;
using System.Runtime.Remoting.Proxies;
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

    // Supply a small UIA tree without inspecting the developer's desktop.
    // Exercise the real walker, including child order and incomplete scans.
    sealed class Provider : RealProxy
    {
        readonly Func<IMethodCallMessage, object> read;

        Provider(Type type, Func<IMethodCallMessage, object> read) : base(type) { this.read = read; }

        public static T Make<T>(Func<IMethodCallMessage, object> read)
        {
            return (T)new Provider(typeof(T), read).GetTransparentProxy();
        }

        public override IMessage Invoke(IMessage message)
        {
            var call = (IMethodCallMessage)message;
            return new ReturnMessage(read(call), null, 0, null, call);
        }
    }

    sealed class Node
    {
        public readonly UIA.IUIAutomationElement element;
        public Node first, next, previous, parent;
        public bool current;
        public bool offscreen;
        public string name;
        public SelectionQuery query;

        public Node(int kind, Bounds box, params Node[] children)
        {
            if (children.Length > 0) first = children[0];
            for (int i = 0; i < children.Length; i++) {
                children[i].parent = this;
                if (i == 0) continue;
                children[i].previous = children[i - 1];
                children[i - 1].next = children[i];
            }
            element = Provider.Make<UIA.IUIAutomationElement>(call => {
                switch (call.MethodName) {
                    case "FindAll": return query.Find(this, call.Args);
                    case "get_CurrentProcessId": return 7;
                    case "get_CurrentControlType": return kind;
                    case "get_CurrentIsOffscreen": return offscreen ? 1 : 0;
                    case "get_CurrentAriaProperties": return current ? "current=page" : "";
                    case "get_CurrentName": return name ?? (kind == 50020 ? "Folder" : "Conversation");
                    case "get_CurrentBoundingRectangle": return new UIA.tagRECT {
                        left = box.left, top = box.top, right = box.right, bottom = box.bottom };
                    default: throw new Exception(call.MethodName);
                }
            });
        }
    }

    // Simulate both the property query and a provider that only supports
    // walking. Use a different button identity to force a late rejection.
    sealed class SelectionQuery
    {
        public bool rejectButton, failChildren, documentOff;
        public int searches, filtered;
        readonly Dictionary<object, HashSet<int>> filters = new Dictionary<object, HashSet<int>>(new Identity());

        public object Condition(IMethodCallMessage call)
        {
            var condition = Provider.Make<UIA.IUIAutomationCondition>(c => { throw new Exception(c.MethodName); });
            var types = new HashSet<int>();
            if (call.MethodName == "CreatePropertyConditionEx") {
                Check((int)call.Args[0] == 30102 && (string)call.Args[1] == "current=page" &&
                    (UIA.PropertyConditionFlags)call.Args[2] == UIA.PropertyConditionFlags.PropertyConditionFlags_MatchSubstring,
                    "ARIA candidate filter");
            } else if (call.MethodName == "CreatePropertyCondition") {
                Check((int)call.Args[0] == 30003, "control type filter");
                types.Add((int)call.Args[1]);
            } else {
                types.UnionWith(filters[call.Args[0]]);
                types.UnionWith(filters[call.Args[1]]);
            }
            filters.Add(condition, types);
            return condition;
        }

        static void Collect(Node n, List<UIA.IUIAutomationElement> hits)
        {
            for (var c = n.first; c != null; c = c.next) {
                if (c.current) hits.Add(c.element);
                Collect(c, hits);
            }
        }

        public object Find(Node n, object[] args)
        {
            var hits = new List<UIA.IUIAutomationElement>();
            var types = filters[args[1]];
            if ((UIA.TreeScope)args[0] == UIA.TreeScope.TreeScope_Children) {
                filtered++;
                if (failChildren) throw new System.Runtime.InteropServices.COMException();
                Check(types.SetEquals(new[] { 50026, 50033, 50032, 50008, 50007, 50000 }), "containers and candidate buttons");
                for (var c = n.first; c != null; c = c.next)
                    if (types.Contains(c.element.CurrentControlType)) hits.Add(c.element);
            } else {
                Check((UIA.TreeScope)args[0] == UIA.TreeScope.TreeScope_Descendants && types.Count == 0,
                    "search all projects in the sidebar");
                searches++;
                Collect(n, hits);
            }
            return Provider.Make<UIA.IUIAutomationElementArray>(call => {
                if (call.MethodName == "get_Length") return hits.Count;
                if (call.MethodName == "GetElement") return hits[(int)call.Args[0]];
                throw new Exception(call.MethodName);
            });
        }
    }

    static Locator.Frame Frame()
    {
        return new Locator.Frame { pid = 7, dpi = 96, bounds = Box(0, 0, 1200, 800) };
    }

    static UiProbe.Result Scan(params Node[] children)
    {
        return ReadTree(Frame(), null, children);
    }

    static UiProbe.Result ReadTree(Locator.Frame frame, SelectionQuery query, params Node[] children)
    {
        var root = new Node(50030, frame.bounds, children) { offscreen = query != null && query.documentOff };
        var links = new Dictionary<object, Node>(new Identity());
        Action<Node> add = null;
        add = n => {
            n.query = query;
            links.Add(n.element, n);
            for (var child = n.first; child != null; child = child.next) add(child);
        };
        add(root);
        var walker = Provider.Make<UIA.IUIAutomationTreeWalker>(call => {
            var node = links[call.Args[0]];
            Node result;
            switch (call.MethodName) {
                case "GetFirstChildElement": result = node.first; break;
                case "GetNextSiblingElement": result = node.next; break;
                case "GetPreviousSiblingElement": result = node.previous; break;
                case "GetParentElement": result = node.parent; break;
                default: throw new Exception(call.MethodName);
            }
            return result == null ? null : result.element;
        });
        var ui = Provider.Make<UIA.IUIAutomation>(call => {
            switch (call.MethodName) {
                case "ElementFromHandle": return root.element;
                case "get_RawViewWalker": return walker;
                case "CreatePropertyConditionEx":
                case "CreatePropertyCondition":
                case "CreateOrCondition":
                    if (query == null) throw new System.Runtime.InteropServices.COMException();
                    return query.Condition(call);
                case "CompareElements":
                    if (query.rejectButton && links[call.Args[0]].element.CurrentControlType == 50000) return 0;
                    return Object.ReferenceEquals(call.Args[0], call.Args[1]) ? 1 : 0;
                default: throw new Exception(call.MethodName);
            }
        });
        return UiProbe.Read(ui, frame, () => true);
    }

    sealed class Identity : IEqualityComparer<object>
    {
        public new bool Equals(object a, object b) { return Object.ReferenceEquals(a, b); }
        public int GetHashCode(object o) { return System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(o); }
    }

    static Node Composer()
    {
        return new Node(50026, Box(300, 684, 800, 100),
            new Node(50004, Box(310, 694, 780, 40)), new Node(50000, Box(308, 748, 28, 28)),
            new Node(50000, Box(336, 748, 90, 28)), new Node(50006, Box(840, 754, 16, 16)),
            new Node(50000, Box(860, 748, 130, 28)), new Node(50000, Box(1000, 748, 28, 28)),
            new Node(50000, Box(1060, 748, 28, 28)));
    }

    static Node SelectedProject(bool projectOff = false, bool titleOff = false,
        bool rowOff = false, string titleName = null, string projectName = null)
    {
        var b = new Bounds();
        var title = new Node(50000, b) { current = true, offscreen = titleOff, name = titleName };
        var row = new Node(50026, b, title) { current = true, offscreen = rowOff };
        var threads = new Node(50026, b, new Node(50008, b,
            new Node(50007, b, new Node(50026, b, row))));
        var project = new Node(50020, b) { offscreen = projectOff, name = projectName };
        var label = new Node(50000, b, new Node(50026, b, project));
        return new Node(50007, b, new Node(50026, b, label), threads);
    }

    static Node Branch(Bounds box, int count)
    {
        var children = new Node[count];
        for (int i = 0; i < count; i++) children[i] = new Node(50020, new Bounds());
        return new Node(50026, box, children);
    }

    static void TargetedSelection()
    {
        var box = Box(0, 32, 260, 768);
        var query = new SelectionQuery();
        var large = new Node(50026, box, SelectedProject(), Branch(box, 510));
        var result = ReadTree(Frame(), query, large, Composer());
        Check(result.anchor.HasValue && result.binding != null && query.searches == 1 && query.filtered == 0,
            "unique verified row survives a long sidebar");
        Check(ReadTree(Frame(), query, new Node(50026, box, SelectedProject(), SelectedProject()),
            Composer()).binding == null, "multiple candidate rows");
        Check(ReadTree(Frame(), query, new Node(50026, box, new Node(50030, box, SelectedProject())),
            Composer()).binding == null, "ignore embedded candidate");
        query.rejectButton = true;
        foreach (int count in new[] { 460, 470, 472 }) {
            var side = new Node(50026, box, SelectedProject(), Branch(box, count));
            result = ReadTree(Frame(), query, side, Composer());
            Check(result.anchor.HasValue && result.binding != null && query.filtered > 0, "late fallback");
        }
        var groups = new Node[470];
        for (int i = 0; i < groups.Length; i++) groups[i] = new Node(50026, box);
        var dense = new Node(50026, box, SelectedProject(), new Node(50026, box, groups));
        var activation = Frame();
        result = ReadTree(activation, query, dense, Composer());
        Check(result.anchor.HasValue && result.binding == null, "do not reuse partial selection");
        int previous = query.searches;
        Check(ReadTree(activation, query, dense, Composer()).binding != null && query.searches == previous,
            "recover on the next ordinary scan");
        Check(ReadTree(activation, query, new Node(50026, box), Composer()).binding == null, "no stale selection");
        query.failChildren = true;
        activation = Frame();
        result = ReadTree(activation, query, dense, Composer());
        Check(result.anchor.HasValue && result.binding == null && query.searches == previous + 1,
            "reactivation retries the query and rejects a failed provider");
        Check(ReadTree(activation, query, dense, Composer()).binding != null, "recover after provider failure");
    }

    static Node ButtonProject(string text = "Conversation", bool off = false, bool missingHeader = false)
    {
        var b = new Bounds();
        var button = new Node(50000, b) { current = true, name = text, offscreen = off };
        var row = new Node(50026, b, button) { offscreen = off };
        var threads = new Node(50026, b, new Node(50008, b, new Node(50007, b, row)));
        var name = new Node(50020, b) { offscreen = off };
        var header = new Node(50026, b, new Node(50000, b, new Node(50026, b, name), new Node(50000, b)));
        var wrapper = missingHeader ? new Node(50026, b, threads) : new Node(50026, b, header, threads);
        return new Node(50007, b, wrapper);
    }

    static void ButtonSelection()
    {
        var box = Box(0, 32, 260, 768);
        var legacy = Scan(new Node(50026, box, SelectedProject()), Composer()).binding;
        foreach (var query in new SelectionQuery[] { new SelectionQuery(), null, new SelectionQuery { rejectButton = true } }) {
            Func<Node, object> read = project => ReadTree(Frame(), query, new Node(50026, box, project), Composer()).binding;
            Check(legacy.Equals(read(ButtonProject())), "button-only selection matches legacy identity");
            Check(legacy.Equals(read(ButtonProject(off: true))), "button-only selection after scrolling");
            Check(read(ButtonProject("Old page")) == null, "button requires a matching document");
            Check(read(ButtonProject(missingHeader: true)) == null, "no guessing a neighboring project");
            Check(read(new Node(50030, box, ButtonProject())) == null, "button in embedded document");
            var both = new Node(50026, box, ButtonProject(), ButtonProject());
            Check(ReadTree(Frame(), query, both, Composer()).binding == null, "duplicate current buttons");
        }
        var large = new Node(50026, box, ButtonProject(), Branch(box, 510));
        Check(legacy.Equals(ReadTree(Frame(), new SelectionQuery(), large, Composer()).binding), "fast button query");
        var side = new Node(50026, box, ButtonProject());
        Check(ReadTree(Frame(), new SelectionQuery { documentOff = true }, side, Composer()).binding == null,
            "hidden document cannot verify button");
    }

    static void MixedSelections()
    {
        var box = Box(0, 32, 260, 768);
        foreach (var query in new SelectionQuery[] { new SelectionQuery(), null, new SelectionQuery { rejectButton = true } }) {
            var mixed = new Node(50026, box, SelectedProject(), ButtonProject());
            var result = ReadTree(Frame(), query, mixed, Composer());
            Check(result.anchor.HasValue && result.binding == null, "conflicting current button and legacy selection");
        }
    }

    static void ScrolledProjectLabel()
    {
        var box = Box(0, 32, 260, 768);
        foreach (var query in new SelectionQuery[] { new SelectionQuery(), null, new SelectionQuery { rejectButton = true } }) {
            Func<Node, object> read = project => ReadTree(Frame(), query, new Node(50026, box, project), Composer()).binding;
            var signal = read(SelectedProject(projectOff: true));
            Check(signal != null && signal.Equals(read(SelectedProject())) &&
                signal.GetType().GetProperty("pageVerified") != null, "scrolled project keeps the verified row");
            Check(signal.Equals(read(SelectedProject(true, titleOff: true))), "scrolled thread button");
            Check(signal.Equals(read(SelectedProject(true, true, true))), "scrolled project and thread match their page");
            Check(read(SelectedProject(true, true, true, titleName: "Previous page")) == null,
                "never follow a stale offscreen row after navigation");
            Check(read(SelectedProject(true, true, true, projectName: "")) == null, "unavailable project");
            Check(read(SelectedProject(false, true, true)) == null, "hidden title alone is not a scrolled project");
            Check(read(SelectedProject(true, rowOff: true)) == null, "hidden row container");
            Check(read(SelectedProject(true, titleName: "Previous page")) == null, "offscreen project needs matching page");
            Check(read(SelectedProject(true, projectName: " ")) == null, "missing project name");
            Check(read(SelectedProject(titleName: "Other")) != null, "visible labels keep ordinary matching");
            var two = new Node(50026, box, SelectedProject(true), SelectedProject());
            Check(ReadTree(Frame(), query, two, Composer()).binding == null, "second selection is ambiguous");
            var hidden = new Node(50026, box, SelectedProject(true, true, true), SelectedProject(true, true, true));
            Check(ReadTree(Frame(), query, hidden, Composer()).binding == null, "ambiguous offscreen selection");
        }
        var off = new Node(50026, box, SelectedProject(true, true, true));
        Check(ReadTree(Frame(), new SelectionQuery { documentOff = true }, off, Composer()).binding == null,
            "offscreen selection needs a visible document");
        int reads = 0;
        Check(UiProbe.ReadLabels(() => true, () => "Chat", () => ++reads == 1 ? "Folder" : "Other",
            () => "Chat", true) == null, "reject a project change between reads");
    }

    static void ScrollAndSelection()
    {
        var gap = Scan(Composer()).anchor;
        Check(gap.HasValue && gap.Value.left == 434, "fixed composer");
        var side = Box(0, 32, 260, 768);
        foreach (int y in new[] { -30810, -34610, -39700, -40500, 48 }) {
            var history = Branch(Box(316, y, 769, 41297), 510);
            var result = Scan(new Node(50026, side, SelectedProject()), history, Composer());
            Check(result != null && gap.Equals(result.anchor) && result.binding != null &&
                result.binding.GetType().GetProperty("pageVerified") != null, "scroll must retain gap and selection");
        }
        var partial = Scan(new Node(50026, side, SelectedProject(), Branch(side, 510)), Composer());
        Check(gap.Equals(partial.anchor) && partial.binding == null, "partial sidebar must not bind");
        var deep = SelectedProject();
        for (int i = 0; i < 43; i++) deep = new Node(50026, side, deep);
        partial = Scan(Composer(), new Node(50026, side, SelectedProject(), deep));
        Check(gap.Equals(partial.anchor) && partial.binding == null, "sidebar depth overflow");
        var ambiguous = Scan(new Node(50026, side, SelectedProject(), SelectedProject()), Composer());
        Check(gap.Equals(ambiguous.anchor) && ambiguous.binding == null, "two current rows");
        var shell = Box(-1, -1, 1202, 803);
        Check(gap.Equals(Scan(new Node(50026, shell, Composer())).anchor), "rounded window wrapper");
        Check(Scan(Composer(), Branch(shell, 510)) == null, "partial layout cannot establish uniqueness");
        var shared = Scan(Branch(shell, 270), new Node(50026, side, SelectedProject(), Branch(side, 240)), Composer());
        Check(gap.Equals(shared.anchor) && shared.binding == null, "layout and selection share one budget");
        var crowded = Scan(Branch(shell, 476), new Node(50026, side, SelectedProject()), Composer());
        Check(gap.Equals(crowded.anchor) && crowded.binding == null, "count project lookup in selection budget");
        Check(!Scan(Composer(), Composer()).anchor.HasValue, "two real composers are ambiguous");
        var scaled = Box(-2349, 0, 2349, 1819);
        Check(UiProbe.Classify(50026, true, scaled, Box(-1560, -60000, 1290, 72270), 1.75) ==
            UiProbe.Part.Ignore, "oversized history on a scaled secondary monitor");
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
        ScrollAndSelection();
        TargetedSelection();
        ButtonSelection();
        MixedSelections();
        ScrolledProjectLabel();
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
