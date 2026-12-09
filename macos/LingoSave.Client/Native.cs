using System.Runtime.InteropServices;

namespace LingoSave.Client;

internal static partial class Native
{
    const string ObjC = "/usr/lib/libobjc.A.dylib";
    internal static nint Class(string name) => objc_getClass(name);
    internal static nint Sel(string name) => sel_registerName(name);
    internal static nint Str(string value) => Utf8(Class("NSString"), Sel("stringWithUTF8String:"), value);
    internal static string Text(nint value) => Marshal.PtrToStringUTF8(Send(value, "UTF8String")) ?? "";
    internal static nint Send(nint obj, string sel) => Msg(obj, Sel(sel));
    internal static nint Send(nint obj, string sel, nint a) => Msg1(obj, Sel(sel), a);
    internal static nint Send(nint obj, string sel, nint a, nint b) => Msg2(obj, Sel(sel), a, b);
    internal static nint Send(nint obj, string sel, nint a, nint b, nint c) => Msg3(obj, Sel(sel), a, b, c);
    internal static nint New(string cls) => Send(Send(Class(cls), "alloc"), "init");
    [StructLayout(LayoutKind.Sequential)] internal struct Rect(double x, double y, double w, double h)
    { internal double X=x, Y=y, Width=w, Height=h; }
    [StructLayout(LayoutKind.Sequential)] struct Block { internal nint Isa; internal int Flags, Reserved; internal nint Invoke; }
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void CompleteInteger(nint block, nint value);
    internal static void Complete(nint block, nint value) => Marshal.GetDelegateForFunctionPointer<CompleteInteger>(Marshal.PtrToStructure<Block>(block).Invoke)(block, value);
    internal static nint Window(Rect rect) => InitWindow(Send(Class("NSWindow"), "alloc"), Sel("initWithContentRect:styleMask:backing:defer:"), rect, 15, 2, 0);
    internal static nint WebView(Rect rect, nint config) => InitWeb(Send(Class("WKWebView"), "alloc"), Sel("initWithFrame:configuration:"), rect, config);
    internal static void AddMethod(nint cls, string sel, nint callback, string encoding)
    { if (!class_addMethod(cls, Sel(sel), callback, encoding)) throw new InvalidOperationException(sel); }
    internal static nint AllocateClass(string name) => objc_allocateClassPair(Class("NSObject"), name, 0);
    internal static void RegisterClass(nint cls) => objc_registerClassPair(cls);
    [DllImport(ObjC)] static extern nint objc_getClass(string name);
    [DllImport(ObjC)] static extern nint sel_registerName(string name);
    [DllImport(ObjC)] static extern nint objc_allocateClassPair(nint parent, string name, nuint bytes);
    [DllImport(ObjC)] static extern void objc_registerClassPair(nint cls);
    [DllImport(ObjC)] [return: MarshalAs(UnmanagedType.I1)] static extern bool class_addMethod(nint cls, nint selector, nint callback, string encoding);
    [DllImport(ObjC, EntryPoint="objc_msgSend")] static extern nint Msg(nint obj,nint sel);
    [DllImport(ObjC, EntryPoint="objc_msgSend")] static extern nint Msg1(nint obj,nint sel,nint a);
    [DllImport(ObjC, EntryPoint="objc_msgSend")] static extern nint Msg2(nint obj,nint sel,nint a,nint b);
    [DllImport(ObjC, EntryPoint="objc_msgSend")] static extern nint Msg3(nint obj,nint sel,nint a,nint b,nint c);
    [DllImport(ObjC, EntryPoint="objc_msgSend")] static extern nint Utf8(nint obj,nint sel,[MarshalAs(UnmanagedType.LPUTF8Str)] string text);
    [DllImport(ObjC, EntryPoint="objc_msgSend")] static extern nint InitWindow(nint obj,nint sel,Rect rect,nuint style,nuint backing,byte defer);
    [DllImport(ObjC, EntryPoint="objc_msgSend")] static extern nint InitWeb(nint obj,nint sel,Rect rect,nint configuration);
}
