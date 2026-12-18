using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using UIA;
using Element = UIA.IUIAutomationElement;
using Bounds = Locator.Bounds;

// Only descend through layout containers on paths to navigation or the footer.
// Only check editor geometry. Never read its value or conversation text.
internal sealed class UiProbe
{
    const int Window = 50032, Pane = 50033, Document = 50030, Group = 50026;
    const int List = 50008, Item = 50007, Button = 50000, Text = 50020, ToolBar = 50021;
    const int Edit = 50004, Image = 50006;
    // UIA_PropertyIds is a constants class, not an embeddable COM interface.
    const int ControlTypeProperty = 30003, AriaPropertiesProperty = 30102;
    readonly IUIAutomation ui;
    readonly IUIAutomationTreeWalker walker;
    // The single observer keeps only the affected activation token across
    // samples. A new activation must prove its own selection and geometry.
    static Locator.Frame walkOnly;
    readonly Locator.Frame frame;
    readonly double scale;
    int remaining = 500;
    int sidebars, selections, footers;
    Element sidebar, sidebarDocument, selected, title, project;
    bool buttonOnly;
    int sidebarDepth;
    Element document, header, anchorDocument;
    int headers, headerDepth;
    Bounds? anchor;

    internal sealed class Result
    {
        public object binding;
        public Bounds? anchor;
    }

    internal static Result Read(IUIAutomation ui, Locator.Frame frame, Func<bool> current)
    {
        var root = ui.ElementFromHandle(frame.hwnd);
        if (root.CurrentProcessId != frame.pid) return null;
        var scan = new UiProbe(ui, frame);
        // Only a complete layout scan can establish that the gap is unique.
        try { scan.VisitLayout(root, 0, null); }
        catch (ScanLimitException) { return null; }
        if (!current()) return null;
        var result = new Result { anchor = scan.footers == 1 ? scan.anchor : null };
        // A partial selection cannot nominate a session. Keep the verified
        // foreground gap, never a previous sample's binding.
        try { result.binding = scan.Binding(current); }
        catch (ScanLimitException) { result.binding = null; }
        catch (COMException) { walkOnly = frame; }
        return current() ? result : null;
    }

    UiProbe(IUIAutomation ui, Locator.Frame frame)
    {
        this.ui = ui;
        walker = ui.RawViewWalker;
        this.frame = frame;
        scale = frame.dpi / 96.0;
    }

    static Bounds Box(Element e)
    {
        var r = e.CurrentBoundingRectangle;
        return new Bounds { left = r.left, right = r.right, top = r.top, bottom = r.bottom };
    }

    internal static bool Current(string aria)
    {
        return aria != null && Array.IndexOf(aria.Split(';'), "current=page") >= 0;
    }

    internal static string Digest(string name)
    {
        if (String.IsNullOrWhiteSpace(name)) return null;
        string normalized = Regex.Replace(name.Normalize().Trim(), @"\s+", " ");
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(normalized)))
                .Replace("-", "").ToLowerInvariant();
    }

    internal enum Part { Ignore, Container, Sidebar, Footer }

    internal static Part Classify(int kind, bool insideDocument, Bounds f, Bounds b, double scale)
    {
        // Embedded pages can remain in the accessibility tree even when
        // another conversation is active. Never search their contents.
        if (kind == Document && insideDocument) return Part.Ignore;
        double y = f.bottom - 38 * scale;
        bool left = Math.Abs((double)b.left - f.left) <= 8 * scale;
        double x = f.left + 0.58 * (f.right - f.left);
        bool reachesToolbar = b.top <= y && b.bottom >= y;
        bool bottom = reachesToolbar && b.left <= x && b.right >= x;
        if (!left && !bottom) return Part.Ignore;
        double width = (double)b.right - b.left, height = (double)b.bottom - b.top;
        // A scrolled transcript can cross the toolbar probe even though its
        // content extends far outside the window. The fixed composer lives
        // in a sibling branch. Allow for rounded edges on the window shell.
        if (insideDocument && kind == Group && bottom &&
            (b.top < f.top - 8 * scale || b.bottom > f.bottom + 8 * scale)) return Part.Ignore;
        if (kind == Group && left && width >= 140 * scale && width < (f.right - f.left) / 2 &&
            height >= (f.bottom - f.top) * 0.6) {
            // A parked panel can mimic the left edge and width of a sidebar.
            // Reject the entire subtree before it spends the selection budget.
            return reachesToolbar ? Part.Sidebar : Part.Ignore;
        }
        if (kind == Group && bottom && height >= 76 * scale &&
            f.bottom - b.bottom >= 10 * scale && f.bottom - b.bottom <= 22 * scale) return Part.Footer;
        return Part.Container;
    }

    sealed class ScanLimitException : Exception {}

    void Spend(int depth)
    {
        if (--remaining < 0 || depth > 42) throw new ScanLimitException();
    }

    void VisitLayout(Element e, int depth, Element owner)
    {
        Spend(depth);
        int kind = e.CurrentControlType;
        if (kind == ToolBar) {
            if (HeaderArea(frame.bounds, Box(e), scale) && e.CurrentIsOffscreen == 0) {
                headers++;
                header = e;
                headerDepth = depth;
                document = owner;
            }
            return;
        }
        if (kind != Group && kind != Pane && kind != Document && kind != Window) return;
        Bounds b = Box(e);
        var part = Classify(kind, owner != null, frame.bounds, b, scale);
        if (part == Part.Ignore) return;
        if (kind == Document) owner = e;
        if (part == Part.Sidebar) {
            sidebars++;
            sidebar = e;
            sidebarDocument = owner;
            sidebarDepth = depth;
            return;
        }
        if (part == Part.Footer) {
            var gap = Footer(e, b, depth);
            if (gap.HasValue) { anchor = gap; anchorDocument = owner; footers++; return; }
        }
        for (var c = walker.GetFirstChildElement(e); c != null; c = walker.GetNextSiblingElement(c))
            VisitLayout(c, depth + 1, owner);
    }

    bool TrySelectedRow()
    {
        var condition = ui.CreatePropertyConditionEx(AriaPropertiesProperty, "current=page",
            PropertyConditionFlags.PropertyConditionFlags_MatchSubstring);
        var hits = sidebar.FindAll(TreeScope.TreeScope_Descendants, condition);
        int count = hits == null ? 0 : hits.Length;
        if (count != 1 && count != 2) return false;
        Element row = null, button = null;
        for (int i = 0; i < count; i++) {
            Spend(sidebarDepth + 1);
            var hit = hits.GetElement(i);
            if (hit == null || !Current(hit.CurrentAriaProperties)) return false;
            if (Is(hit, Group)) row = hit;
            else if (Is(hit, Button)) button = hit;
        }
        if (button == null) return false;
        if (count == 1) {
            Spend(sidebarDepth + 1);
            row = walker.GetParentElement(button);
            if (!Is(row, Group) || Current(row.CurrentAriaProperties)) return false;
        }
        if (row == null) return false;

        // A descendant query can include embedded pages. Prove the same
        // raw ancestry and project/thread nesting required by VisitRows.
        int depth = sidebarDepth, items = 0;
        var parent = row;
        while (true) {
            Spend(++depth);
            parent = walker.GetParentElement(parent);
            if (parent == null) return false;
            if (ui.CompareElements(parent, sidebar) != 0) break;
            int kind = parent.CurrentControlType;
            if (!RowContainer(kind)) return false;
            if (kind == Item) items++;
        }
        if (items != 2) return false;
        InspectRow(row, depth, count == 1);
        if (selected == null || ui.CompareElements(title, button) == 0) return false;
        selections = 1;
        return true;
    }

    static bool RowContainer(int kind)
    {
        return kind == Group || kind == Pane || kind == Window || kind == List || kind == Item;
    }

    IUIAutomationCondition ContainerTypes()
    {
        IUIAutomationCondition types = null;
        // A current button is also a candidate, but never a container.
        foreach (int kind in new[] { Group, Pane, Window, List, Item, Button }) {
            var part = ui.CreatePropertyCondition(ControlTypeProperty, kind);
            types = types == null ? part : ui.CreateOrCondition(types, part);
        }
        return types;
    }

    void SearchSidebar()
    {
        if (Object.ReferenceEquals(walkOnly, frame)) {
            try { VisitRows(sidebar, sidebarDepth, 0, null); }
            catch (ScanLimitException) { walkOnly = null; throw; }
            return;
        }
        walkOnly = null;
        int before = remaining;
        try {
            try {
                if (TrySelectedRow()) return;
            } catch (COMException) {
                // Older providers may not implement substring matching.
                walkOnly = frame;
            }
            selected = title = project = null;
            buttonOnly = false;
            selections = 0;
            var filter = remaining < before && walkOnly == null ? ContainerTypes() : null;
            VisitRows(sidebar, sidebarDepth, 0, filter);
        } catch (ScanLimitException) {
            // Never replenish this sample. Give the next ordinary poll the
            // full walk budget, without retaining partial identity evidence.
            walkOnly = frame;
            throw;
        }
    }

    IEnumerable<Element> RowChildren(Element parent, IUIAutomationCondition filter)
    {
        if (filter == null) {
            for (var c = walker.GetFirstChildElement(parent); c != null; c = walker.GetNextSiblingElement(c))
                yield return c;
            yield break;
        }
        // Filter only direct children. Never lift rows out of a document.
        var children = parent.FindAll(TreeScope.TreeScope_Children, filter);
        if (children == null) throw new COMException();
        int count = children.Length;
        for (int i = 0; i < count; i++) yield return children.GetElement(i);
    }

    void VisitRows(Element parent, int depth, int items, IUIAutomationCondition filter)
    {
        foreach (var c in RowChildren(parent, filter)) {
            Spend(depth + 1);
            int kind = c.CurrentControlType;
            // Legacy marked groups are handled below without descending
            // into them. A button encountered here has no marked parent.
            if (kind == Button && items == 2 && Current(c.CurrentAriaProperties)) {
                selections++;
                if (Is(parent, Group)) InspectRow(parent, depth, true);
                continue;
            }
            if (!RowContainer(kind)) continue;
            if (kind == Group && items > 0 && Current(c.CurrentAriaProperties)) {
                selections++;
                if (items == 2) InspectRow(c, depth + 1);
                continue;
            }
            VisitRows(c, depth + 1, items + (kind == Item ? 1 : 0), filter);
        }
    }

    static bool Is(Element e, int kind) { return e != null && e.CurrentControlType == kind; }

    void InspectRow(Element row, int depth, bool single = false)
    {
        Element button = null;
        for (var c = walker.GetFirstChildElement(row); c != null; c = walker.GetNextSiblingElement(c)) {
            Spend(depth + 1);
            if (!Is(c, Button) || !Current(c.CurrentAriaProperties)) continue;
            if (button != null) return;
            button = c;
        }
        if (!Is(button, Button) || !Current(button.CurrentAriaProperties)) return;
        var parent = row;
        // The button-only layout has one fewer group inside the thread
        // item and wraps the header and thread list together instead.
        var path = single ? new[] { Item, List, Group } : new[] { Group, Item, List, Group };
        foreach (int type in path) {
            Spend(--depth);
            parent = walker.GetParentElement(parent);
            if (!Is(parent, type)) return;
        }
        if (single) {
            Spend(depth - 1);
            var wrapper = walker.GetParentElement(parent);
            if (!Is(wrapper, Group)) return;
            Spend(depth - 2);
            if (!Is(walker.GetParentElement(wrapper), Item)) return;
        }
        // A nested thread list and the project header are adjacent siblings
        // inside the same project item. Never infer association by proximity.
        Spend(depth);
        var header = walker.GetPreviousSiblingElement(parent);
        if (!Is(header, Group)) return;
        Spend(depth + 1);
        var label = walker.GetFirstChildElement(header);
        if (!Is(label, Button)) return;
        Spend(depth + 2);
        var group = walker.GetFirstChildElement(label);
        if (!Is(group, Group)) return;
        Spend(depth + 3);
        var name = walker.GetFirstChildElement(group);
        if (!Is(name, Text)) return;
        selected = row;
        buttonOnly = single;
        title = button;
        project = name;
    }

    internal static bool Unique(int sidebarCount, int selectionCount)
    {
        return sidebarCount == 1 && selectionCount == 1;
    }

    internal static bool MatchesComposer(int count, object composerDocument, object selectionDocument)
    {
        // Manual placement still works when no automatic gap is available.
        return count == 0 || (count == 1 && composerDocument != null &&
            Object.ReferenceEquals(composerDocument, selectionDocument));
    }

    object Binding(Func<bool> current)
    {
        if (!MatchesComposer(footers, anchorDocument, sidebars == 0 ? document : sidebarDocument))
            return null;
        if (sidebars == 0 && headers == 1 && document != null && current()) {
            Spend(headerDepth + 1);
            var button = walker.GetFirstChildElement(header);
            if (!Is(button, Button)) return null;
            var hash = ReadHeader(() => current() && document.CurrentIsOffscreen == 0 &&
                Visible(Box(document), Box(header), header.CurrentIsOffscreen) &&
                Visible(Box(header), Box(button), button.CurrentIsOffscreen),
                () => document.CurrentName, () => button.CurrentName);
            if (hash == null) return null;
            return new { titleHash = hash, headerVerified = true };
        }
        if (sidebars != 1) return null;
        SearchSidebar();
        if (!Unique(sidebars, selections) || selected == null) return null;
        // Scrolling can take the entire project out of view. Require the
        // live document and both labels to agree twice in that case.
        bool projectOff = project.CurrentIsOffscreen != 0;
        bool titleOff = title.CurrentIsOffscreen != 0;
        if (titleOff && !projectOff) return null;
        if (projectOff && !titleOff && selected.CurrentIsOffscreen != 0) return null;
        // A lone marker always needs an independent, visible page match.
        var signal = ReadLabels(() => Current(selected.CurrentAriaProperties) == !buttonOnly &&
            Current(title.CurrentAriaProperties) && current(),
            () => title.CurrentName, () => project.CurrentName,
            () => sidebarDocument != null && sidebarDocument.CurrentIsOffscreen == 0 ?
                sidebarDocument.CurrentName : null, buttonOnly || projectOff);
        if (signal == null || (title.CurrentIsOffscreen != 0) != titleOff) return null;
        if ((project.CurrentIsOffscreen != 0) != projectOff) return null;
        if (projectOff && !titleOff && selected.CurrentIsOffscreen != 0) return null;
        return signal;
    }

    // The collapsed layout places the conversation toolbar at the top left.
    // Never read an arbitrary button in a message, open menu or side panel.
    internal static bool HeaderArea(Bounds frame, Bounds box, double scale)
    {
        return box.left >= frame.left - 1 && box.left - frame.left <= 96 * scale &&
            box.top >= frame.top && box.top - frame.top <= 54 * scale &&
            box.bottom - box.top >= 24 * scale && box.bottom - box.top <= 64 * scale &&
            box.right - box.left >= 96 * scale && box.right <= frame.right + 2;
    }

    internal static string ReadHeader(Func<bool> current, Func<string> page, Func<string> button)
    {
        if (!current()) return null;
        var hash = Digest(page());
        if (hash == null || !current() || hash != Digest(button())) return null;
        // Navigation can replace the heading and page name in different frames.
        return current() && hash == Digest(page()) && current() && hash == Digest(button()) && current()
            ? hash : null;
    }

    internal static object ReadLabels(Func<bool> current, Func<string> readTitle, Func<string> readProject,
        Func<string> readPage = null, bool requirePage = false)
    {
        if (!current()) return null;
        string t = Digest(readTitle());
        if (t == null || !current()) return null;
        string p = Digest(readProject());
        if (p == null || !current()) return null;
        // A moved conversation may still name its original folder in the
        // rollout. Confirm the selected row against its own document twice.
        if (readPage != null && t == Digest(readPage())) {
            if (!current() || t != Digest(readTitle()) || !current() ||
                p != Digest(readProject()) || !current() || t != Digest(readPage()) || !current()) return null;
            return new { titleHash = t, projectHash = p, pageVerified = true };
        }
        if (requirePage || (readPage != null && !current())) return null;
        return new { titleHash = t, projectHash = p };
    }

    internal static bool Visible(Bounds parent, Bounds child, int offscreen)
    {
        return offscreen == 0 && child.left >= parent.left && child.top >= parent.top &&
            child.right <= parent.right && child.bottom <= parent.bottom &&
            child.left < child.right && child.top < child.bottom;
    }

    internal struct FooterItem
    {
        public int kind, offscreen;
        public Bounds box;
    }

    IEnumerable<FooterItem> FooterItems(Element row, int depth)
    {
        for (var c = walker.GetFirstChildElement(row); c != null; c = walker.GetNextSiblingElement(c)) {
            Spend(depth + 1);
            int kind = c.CurrentControlType;
            if (kind != Button && kind != Edit && kind != Image) {
                yield return new FooterItem { kind = kind };
                yield break;
            }
            yield return new FooterItem { kind = kind, box = Box(c), offscreen = c.CurrentIsOffscreen };
        }
    }

    Bounds? Footer(Element row, Bounds box, int depth)
    {
        if (!Visible(frame.bounds, box, row.CurrentIsOffscreen)) return null;
        return ComposerGap(frame.bounds, box, FooterItems(row, depth), scale);
    }

    internal static Bounds? ComposerGap(Bounds frame, Bounds box, IEnumerable<FooterItem> items, double scale)
    {
        var controls = new List<Bounds>();
        int image = -1, previews = 0, lowestPreview = box.top;
        bool editor = false, plainEditorAboveRow = false;
        foreach (var item in items) {
            if (!editor) {
                // Attachments precede the edit field. Never skip a sibling
                // that could occupy the action row or cover part of the gap.
                if (item.kind == Button) {
                    if (++previews > 32 || !Visible(box, item.box, item.offscreen)) return null;
                    lowestPreview = Math.Max(lowestPreview, item.box.bottom);
                    continue;
                }
                if (item.kind != Edit) return null;
                if (previews > 0 && (!Visible(box, item.box, item.offscreen) ||
                    lowestPreview > item.box.top || item.box.bottom > box.bottom - 38 * scale)) return null;
                plainEditorAboveRow = previews == 0 && Visible(box, item.box, item.offscreen) &&
                    item.box.bottom <= box.bottom - 38 * scale;
                editor = true;
                continue;
            }
            if (controls.Count >= 12) return null;
            if (item.kind == Image && image < 0) image = controls.Count;
            else if (item.kind != Button) return null;
            if (!Visible(box, item.box, item.offscreen)) return null;
            controls.Add(item.box);
        }
        return Gap(frame, box, controls, image, scale, plainEditorAboveRow);
    }

    // Older chats without a native context meter have exactly two controls
    // on the left and a wide selector followed by two icons on the right.
    static bool ButtonRow(Bounds box, List<Bounds> controls, double scale)
    {
        if (controls.Count != 5 || controls[0].left - box.left > 14 * scale ||
            box.right - controls[4].right > 14 * scale) return false;
        for (int i = 0; i < controls.Count; i++) {
            double width = (double)controls[i].right - controls[i].left;
            if (i == 1 || i == 2) {
                if (width < (i == 1 ? 36 : 64) * scale) return false;
            } else if (width < 24 * scale || width > 32 * scale) return false;
            if (i != 0 && i != 2 && controls[i].left - controls[i - 1].right > 12 * scale) return false;
        }
        return true;
    }

    internal static Bounds? Gap(Bounds frame, Bounds box, List<Bounds> controls, int image, double scale,
        bool plainEditorAboveRow = false)
    {
        double margin = (double)frame.bottom - box.bottom;
        bool noMeter = image == -1 && plainEditorAboveRow && ButtonRow(box, controls, scale);
        if ((!noMeter && (image < 2 || controls.Count - image < 4)) || margin < scale * 10 || margin > scale * 22 ||
            box.left < frame.left || box.right > frame.right || box.top < frame.top ||
            box.bottom - box.top < scale * 76) return null;
        double center = box.bottom - scale * 22;
        int previous = box.left;
        for (int i = 0; i < controls.Count; i++) {
            Bounds b = controls[i];
            double height = (double)b.bottom - b.top;
            // UIA rounds touching controls outwards to physical pixels. Their
            // shared edge can overlap by one pixel, even far from the gap.
            if (b.left < box.left || (long)previous - b.left > 1 || b.right <= previous ||
                b.right > box.right || b.left >= b.right ||
                Math.Abs(b.top + height / 2 - center) > 2 * scale) return null;
            if (i == image) {
                if (height < 13 * scale || height > 20 * scale || Math.Abs(b.right - b.left - height) > 2) return null;
            } else if (height < 24 * scale || height > 32 * scale) return null;
            previous = b.right;
        }
        int pad = (int)Math.Ceiling(8 * scale);
        int boundary = noMeter ? 2 : image;
        int left = controls[boundary - 1].right + pad, right = controls[boundary].left - pad;
        if (right - left < 80 * scale) return null; // Compact, track-only strip after both safety insets.
        return new Bounds {
            left = left, right = right,
            top = (int)Math.Ceiling(center - 14 * scale), bottom = (int)Math.Floor(center + 14 * scale)
        };
    }
}
