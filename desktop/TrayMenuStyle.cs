using System;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace LingoSaveDesktop
{
    internal enum TrayMenuItemKind { Header, Empty, Task, More, Open, Exit }

    internal sealed class TrayMenuItem : ToolStripMenuItem
    {
        internal readonly TrayMenuItemKind Kind;
        internal readonly TrayTaskInfo Task;

        internal TrayMenuItem(TrayMenuItemKind kind, string text, Action action = null, TrayTaskInfo task = null)
            : base(text)
        {
            Kind = kind;
            Task = task;
            Enabled = action != null;
            if (action != null) Click += delegate { action(); };
        }

        internal int LogicalHeight
        {
            get
            {
                switch (Kind)
                {
                    case TrayMenuItemKind.Header: return 34;
                    case TrayMenuItemKind.Task: return 45;
                    case TrayMenuItemKind.More: return 31;
                    case TrayMenuItemKind.Exit: return 40;
                    default: return 36;
                }
            }
        }
    }

    public sealed class RoundedTrayMenu : ContextMenuStrip
    {
        private const int DpiChanged = 0x02E0;
        private const float LogicalWidth = 176.4f;
        private int dpi = 96;
        private Size regionSize;
        private int regionDpi;

        internal Font BodyFont { get; private set; }
        internal Font HeadingFont { get; private set; }
        internal Font DetailFont { get; private set; }

        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr window);

        public RoundedTrayMenu()
        {
            ShowImageMargin = false;
            ShowCheckMargin = false;
            DropShadowEnabled = true;
            AccessibleName = "LingoSave";
            Renderer = new TrayMenuRenderer(this);
            SetMenuDpi(DeviceDpi);
        }

        internal int Px(float length)
        {
            return (int)Math.Round(length * dpi / 96f);
        }

        internal void SizeItems()
        {
            int width = Px(LogicalWidth);
            foreach (ToolStripItem item in Items)
            {
                var row = item as TrayMenuItem;
                item.AutoSize = false;
                item.Margin = System.Windows.Forms.Padding.Empty;
                item.Size = new Size(width, Px(row == null ? 11 : row.LogicalHeight));
            }
        }

        private void SetMenuDpi(int value)
        {
            if (value <= 0 || (value == dpi && BodyFont != null)) return;
            dpi = value;
            DisposeFonts();
            BodyFont = new Font("Microsoft YaHei UI", Px(13), FontStyle.Regular, GraphicsUnit.Pixel);
            HeadingFont = new Font(BodyFont, FontStyle.Bold);
            DetailFont = new Font(BodyFont.FontFamily, Px(11), FontStyle.Regular, GraphicsUnit.Pixel);
            SuspendLayout();
            try
            {
                // Native popup width is otherwise measured from the accessibility text for each row.
                var width = new Size(Px(LogicalWidth), 0);
                MaximumSize = Size.Empty;
                MinimumSize = width;
                MaximumSize = width;
                SizeItems();
            }
            finally { ResumeLayout(true); }
            UpdateRegion();
            Invalidate();
        }

        internal void PrepareForTray(Point anchor)
        {
            if (Visible) return;
            Rectangle monitor = Screen.FromPoint(anchor).Bounds;
            if (!monitor.Contains(Location))
                Location = new Point(monitor.Left + monitor.Width / 2, monitor.Top + monitor.Height / 2);

            // NotifyIcon calculates placement before Opening. Create the hidden handle
            // and measure at the target monitor's DPI before it reads the menu size.
            if (!IsHandleCreated) CreateHandle();
            ReadWindowDpi();
            PerformLayout();
        }

        private void ReadWindowDpi()
        {
            if (!IsHandleCreated) return;
            try { SetMenuDpi((int)GetDpiForWindow(Handle)); }
            catch (EntryPointNotFoundException) { SetMenuDpi(DeviceDpi); }
        }

        protected override void OnOpening(CancelEventArgs e)
        {
            ReadWindowDpi();
            base.OnOpening(e);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ReadWindowDpi();
        }

        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            if (m.Msg == DpiChanged) SetMenuDpi((int)(m.WParam.ToInt64() & 0xFFFF));
        }

        protected override void OnSizeChanged(EventArgs e)
        {
            base.OnSizeChanged(e);
            UpdateRegion();
        }

        private void UpdateRegion()
        {
            if (Width < 2 || Height < 2 || (regionSize == Size && regionDpi == dpi)) return;
            regionSize = Size;
            regionDpi = dpi;
            using (GraphicsPath shape = TrayMenuRenderer.RoundedPath(new RectangleF(0, 0, Width, Height), Px(13)))
                Region = new Region(shape);
        }

        private void DisposeFonts()
        {
            if (BodyFont != null) BodyFont.Dispose();
            if (HeadingFont != null) HeadingFont.Dispose();
            if (DetailFont != null) DetailFont.Dispose();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) DisposeFonts();
            base.Dispose(disposing);
        }
    }

    internal sealed class TrayMenuRenderer : ToolStripRenderer
    {
        private static readonly Color Surface = Color.FromArgb(252, 253, 251);
        private static readonly Color Edge = Color.FromArgb(215, 226, 218);
        private static readonly Color Ink = Color.FromArgb(32, 41, 35);
        private static readonly Color Muted = Color.FromArgb(83, 102, 89);
        private static readonly Color Green = Color.FromArgb(49, 95, 77);
        private static readonly Color Amber = Color.FromArgb(142, 86, 48);
        private static readonly Color ExitInk = Color.FromArgb(145, 66, 52);
        private static readonly Color Hover = Color.FromArgb(234, 242, 236);
        private static readonly Color ExitHover = Color.FromArgb(249, 238, 234);
        private static readonly Color EmptySurface = Color.FromArgb(243, 247, 242);
        private const TextFormatFlags TextFlags = TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding |
            TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.VerticalCenter |
            TextFormatFlags.PreserveGraphicsClipping;

        private readonly RoundedTrayMenu menu;

        internal TrayMenuRenderer(RoundedTrayMenu menu)
        {
            this.menu = menu;
        }

        internal static GraphicsPath RoundedPath(RectangleF bounds, float radius)
        {
            float diameter = Math.Min(radius * 2, Math.Min(bounds.Width, bounds.Height));
            var path = new GraphicsPath();
            if (diameter <= 1) { path.AddRectangle(bounds); return path; }
            path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }

        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
        {
            using (var fill = new SolidBrush(SystemInformation.HighContrast ? SystemColors.Menu : Surface))
                e.Graphics.FillRectangle(fill, e.ToolStrip.ClientRectangle);
        }

        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            if (e.ToolStrip.Width < 2 || e.ToolStrip.Height < 2) return;
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var pen = new Pen(SystemInformation.HighContrast ? SystemColors.MenuText : Edge))
            using (var path = RoundedPath(new RectangleF(0.5f, 0.5f, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1), menu.Px(13) - 0.5f))
                e.Graphics.DrawPath(pen, path);
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            var row = e.Item as TrayMenuItem;
            if (row == null) { base.OnRenderMenuItemBackground(e); return; }
            bool selected = row.Enabled && row.Selected;
            bool contrast = SystemInformation.HighContrast;
            if (!selected && (row.Kind != TrayMenuItemKind.Empty || contrast)) return;
            Color color = contrast ? SystemColors.Highlight :
                !selected ? EmptySurface : row.Kind == TrayMenuItemKind.Exit ? ExitHover : Hover;
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            int inset = menu.Px(7);
            using (var fill = new SolidBrush(color))
            using (var path = RoundedPath(new RectangleF(inset, 1, row.Width - inset * 2, row.Height - 2), menu.Px(8)))
                e.Graphics.FillPath(fill, path);
        }

        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            using (var pen = new Pen(SystemInformation.HighContrast ? SystemColors.MenuText : Edge))
                e.Graphics.DrawLine(pen, menu.Px(14), e.Item.Height / 2, e.Item.Width - menu.Px(14), e.Item.Height / 2);
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            var row = e.Item as TrayMenuItem;
            if (row == null) { base.OnRenderItemText(e); return; }
            bool contrast = SystemInformation.HighContrast;
            bool selected = row.Enabled && row.Selected;
            Color text = contrast ? (selected ? SystemColors.HighlightText : SystemColors.MenuText) : Ink;
            Color soft = contrast ? text : Muted;
            Color accent = contrast ? text : Green;
            int inset = menu.Px(12);
            var bounds = new Rectangle(inset, 0, row.Width - inset * 2, row.Height);

            if (row.Task != null)
            {
                DrawTask(e.Graphics, row.Task, bounds, text, soft, contrast ? text : StatusColor(row.Task));
                return;
            }

            Font font = menu.BodyFont;
            if (row.Kind == TrayMenuItemKind.Header) font = menu.HeadingFont;
            if (row.Kind == TrayMenuItemKind.More) font = menu.DetailFont;
            if (row.Kind == TrayMenuItemKind.Header || row.Kind == TrayMenuItemKind.More) text = accent;
            if (row.Kind == TrayMenuItemKind.Empty) text = soft;
            if (row.Kind == TrayMenuItemKind.Open || row.Kind == TrayMenuItemKind.Exit)
            {
                bool exit = row.Kind == TrayMenuItemKind.Exit;
                if (exit && !contrast) text = ExitInk;
                DrawActionIcon(e.Graphics, bounds.Left, (row.Height - menu.Px(16)) / 2, exit, exit ? text : accent);
                bounds.X += menu.Px(26);
                bounds.Width -= menu.Px(26);
            }
            TextRenderer.DrawText(e.Graphics, row.Text, font, bounds, text, TextFlags);
        }

        private static Color StatusColor(TrayTaskInfo task)
        {
            if (task.Status == "running") return Green;
            if (task.Status == "waiting_network" || task.Status == "paused" || task.Status == "pausing") return Amber;
            return Muted;
        }

        private void DrawTask(Graphics graphics, TrayTaskInfo task, Rectangle bounds, Color text, Color soft, Color status)
        {
            var title = new Rectangle(bounds.X, menu.Px(3), bounds.Width, menu.Px(21));
            TextRenderer.DrawText(graphics, task.Title, menu.BodyFont, title, text, TextFlags);

            var detail = new Rectangle(bounds.X, menu.Px(23), bounds.Width, menu.Px(17));
            if (task.Progress.HasValue)
                TextRenderer.DrawText(graphics, task.ProgressText, menu.DetailFont, detail, soft, TextFlags | TextFormatFlags.Right);

            int diameter = menu.Px(5);
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var fill = new SolidBrush(status))
                graphics.FillEllipse(fill, detail.X, detail.Y + (detail.Height - diameter) / 2, diameter, diameter);
            detail.X += menu.Px(12);
            detail.Width -= menu.Px(12);
            TextRenderer.DrawText(graphics, task.StatusText, menu.DetailFont, detail, status, TextFlags);
        }

        private void DrawActionIcon(Graphics graphics, int x, int y, bool exit, Color color)
        {
            var state = graphics.Save();
            try
            {
                graphics.TranslateTransform(x, y);
                float scale = menu.Px(16) / 16f;
                graphics.ScaleTransform(scale, scale);
                graphics.SmoothingMode = SmoothingMode.AntiAlias;
                using (var pen = new Pen(color, 1.45f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                {
                    if (exit)
                    {
                        graphics.DrawArc(pen, 2.5f, 3, 11, 11, 310, 280);
                        graphics.DrawLine(pen, 8, 1.5f, 8, 7.5f);
                    }
                    else
                    {
                        graphics.DrawLines(pen, new[] { new Point(7, 4), new Point(3, 4), new Point(3, 13), new Point(12, 13), new Point(12, 9) });
                        graphics.DrawLines(pen, new[] { new Point(10, 3), new Point(14, 3), new Point(14, 7) });
                        graphics.DrawLine(pen, 7, 10, 14, 3);
                    }
                }
            }
            finally { graphics.Restore(state); }
        }
    }
}
