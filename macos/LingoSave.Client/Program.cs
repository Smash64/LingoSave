using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using static LingoSave.Client.Native;

namespace LingoSave.Client;

internal static class Program
{
    static nint app, window, web, handler;
    static readonly Backend backend = new();
    static string? startupError;
    static unsafe int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--test-backend") return TestBackend(args[1]).GetAwaiter().GetResult();
        if (args.Contains("--self-test"))
        {
            var origin=new Uri("http://127.0.0.1:8765/");
            if (!Backend.IsSession(["8765",new string('a',32)]) || Backend.IsSession(["80",new string('a',32)]) || Backend.IsSession(["8765","invalid"]) ||
                !Backend.IsLocal(new Uri(origin,"api/health"),origin) || Backend.IsLocal(new Uri("https://example.com"),origin) || Backend.IsLocal(new Uri("http://127.0.0.1:8770"),origin)) return 1;
            Console.WriteLine("PASS native client session and navigation boundaries"); return 0;
        }
        if (!OperatingSystem.IsMacOS()) { Console.Error.WriteLine("LingoSave requires macOS."); return 1; }
        NativeLibrary.Load("/System/Library/Frameworks/AppKit.framework/AppKit");
        NativeLibrary.Load("/System/Library/Frameworks/WebKit.framework/WebKit");
        var pool=New("NSAutoreleasePool");
        try
        {
            app=Send(Class("NSApplication"),"sharedApplication");
            Send(app,"setActivationPolicy:",0);
            Send(app,"setAppearance:",Send(Class("NSAppearance"),"appearanceNamed:",Str("NSAppearanceNameAqua")));
            var cls=AllocateClass("LingoSaveApplicationDelegate");
            AddMethod(cls,"applicationDidFinishLaunching:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,void>)&Launched,"v@:@");
            AddMethod(cls,"applicationShouldHandleReopen:hasVisibleWindows:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,byte,byte>)&Reopen,"B@:@B");
            AddMethod(cls,"applicationShouldTerminate:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,nint>)&ShouldQuit,"q@:@");
            AddMethod(cls,"applicationWillTerminate:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,void>)&WillQuit,"v@:@");
            AddMethod(cls,"showWindow:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,void>)&Show,"v@:@");
            AddMethod(cls,"backendReady:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,void>)&Ready,"v@:@");
            AddMethod(cls,"webView:decidePolicyForNavigationAction:decisionHandler:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,nint,nint,void>)&Navigate,"v@:@@@?");
            AddMethod(cls,"webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:",(nint)(delegate* unmanaged[Cdecl]<nint,nint,nint,nint,nint,nint,void>)&OpenFile,"v@:@@@@?");
            RegisterClass(cls);handler=Send(Send(cls,"alloc"),"init");
            Send(app,"setDelegate:",handler);
            SetMenu();
            Send(app,"run");
        }
        finally { Send(pool,"drain"); }
        return 0;
    }
    static async Task<int> TestBackend(string resources)
    {
        var root=Path.Combine(Path.GetTempPath(),"lingosave-client-test-"+Guid.NewGuid().ToString("N"));
        using var test=new Backend(root);
        await test.StartAsync(Path.GetFullPath(resources));
        using var http=new HttpClient(new HttpClientHandler { UseProxy=false });
        var html=await http.GetStringAsync(test.Address);
        if(!html.Contains("LingoSave") || test.HasTasks() || !File.Exists(Path.Combine(root,"mac-session"))) return 1;
        Console.WriteLine("PASS native host starts real backend, serves client UI and records session without launching a browser");
        return 0;
    }
    static void SetMenu()
    {
        var bar=New("NSMenu"); var appItem=New("NSMenuItem"); var menu=New("NSMenu");
        Send(bar,"addItem:",appItem); Send(appItem,"setSubmenu:",menu);
        AddItem(menu,"显示 LingoSave","showWindow:","",handler);
        Send(menu,"addItem:",Send(Class("NSMenuItem"),"separatorItem"));
        AddItem(menu,"隐藏 LingoSave","hide:","h",app);
        AddItem(menu,"退出 LingoSave","terminate:","q",app);
        var editItem=New("NSMenuItem");Send(editItem,"setTitle:",Str("编辑"));
        var edit=New("NSMenu");Send(edit,"setTitle:",Str("编辑"));Send(editItem,"setSubmenu:",edit);Send(bar,"addItem:",editItem);
        foreach(var (title,action,key) in new[]{("撤销","undo:","z"),("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")}) AddItem(edit,title,action,key,0);
        Send(app,"setMainMenu:",bar);
    }
    static void AddItem(nint menu,string title,string action,string key,nint target)
    {
        var item=Send(Send(Class("NSMenuItem"),"alloc"),"initWithTitle:action:keyEquivalent:",Str(title),Sel(action),Str(key));
        Send(item,"setTarget:",target);Send(menu,"addItem:",item);
    }
    static void Present() { Send(window,"makeKeyAndOrderFront:",0);Send(app,"activateIgnoringOtherApps:",1); }
    static void Html(string text) => Send(web,"loadHTMLString:baseURL:",Str("<meta name='color-scheme' content='only light'><body style='font:16px -apple-system;background:#f5f4f0;color:#202923;padding:48px'><h1>LingoSave</h1><p>"+System.Net.WebUtility.HtmlEncode(text)+"</p></body>"),0);
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static void Launched(nint self,nint cmd,nint notification)
    {
        try
        {
            window=Window(new Rect(0,0,1180,820));Send(window,"setTitle:",Str("LingoSave 语影"));Send(window,"setReleasedWhenClosed:",0);Send(window,"center");
            var configuration=New("WKWebViewConfiguration");
            web=WebView(new Rect(0,0,1180,820),configuration);
            Send(web,"setAutoresizingMask:",18);Send(web,"setNavigationDelegate:",handler);Send(web,"setUIDelegate:",handler);
            Send(window,"setContentView:",web);Html("正在启动下载服务…");Present();
            _=Task.Run(async()=>
            {
                try { await backend.StartAsync(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory,"../Resources/app"))); }
                catch(Exception e) { startupError=e.Message; }
                var pool=New("NSAutoreleasePool");
                try { Send(handler,"performSelectorOnMainThread:withObject:waitUntilDone:",Sel("backendReady:"),0,0); }
                finally { Send(pool,"drain"); }
            });
        }
        catch(Exception e) { Alert(e.Message); }
    }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static void Ready(nint self,nint cmd,nint obj)
    {
        try
        {
            if(startupError!=null) { Html(startupError);return; }
            var url=Send(Class("NSURL"),"URLWithString:",Str(backend.Address!.AbsoluteUri));
            Send(web,"loadRequest:",Send(Class("NSURLRequest"),"requestWithURL:",url));
        }
        catch(Exception e) { Html(e.Message); }
    }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static void Show(nint self,nint cmd,nint sender) { Present(); }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static byte Reopen(nint self,nint cmd,nint sender,byte visible) { Present();return 1; }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static nint ShouldQuit(nint self,nint cmd,nint sender)
    {
        try
        {
            if(backend.Address!=null && backend.HasTasks())
            {
                var alert=New("NSAlert");Send(alert,"setMessageText:",Str("仍有进行中或排队的下载"));
                Send(alert,"setInformativeText:",Str("关闭窗口可以继续下载。退出客户端会停止下载服务，未完成任务可在下次打开后恢复。"));
                Send(alert,"addButtonWithTitle:",Str("继续下载"));Send(alert,"addButtonWithTitle:",Str("退出 LingoSave"));
                return Send(alert,"runModal")==1001 ? 1 : 0;
            }
            return 1;
        }
        catch { return 0; }
    }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static void WillQuit(nint self,nint cmd,nint notification) { try { backend.Dispose(); } catch { } }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static void Navigate(nint self,nint cmd,nint view,nint action,nint completion)
    {
        nint policy=0;
        try
        {
            var nativeUrl=Send(Send(action,"request"),"URL");
            var text=Text(Send(nativeUrl,"absoluteString"));
            if (text=="about:blank") policy=1;
            else if(Uri.TryCreate(text,UriKind.Absolute,out var url))
            {
                if(backend.Address!=null && Backend.IsLocal(url,backend.Address)) policy=1;
                else if(Send(action,"navigationType")==0 && url.Scheme is "http" or "https")
                    Send(Send(Class("NSWorkspace"),"sharedWorkspace"),"openURL:",nativeUrl);
            }
        }
        catch { }
        Complete(completion,policy);
    }
    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    static void OpenFile(nint self,nint cmd,nint view,nint parameters,nint frame,nint completion)
    {
        nint urls=0;
        try
        {
            var panel=Send(Class("NSOpenPanel"),"openPanel");
            Send(panel,"setCanChooseFiles:",1);Send(panel,"setCanChooseDirectories:",0);
            Send(panel,"setAllowsMultipleSelection:",Send(parameters,"allowsMultipleSelection"));
            if(Send(panel,"runModal")==1) urls=Send(panel,"URLs");
        }
        catch { }
        Complete(completion,urls);
    }
    static void Alert(string message)
    {
        var alert=New("NSAlert");Send(alert,"setMessageText:",Str("LingoSave"));Send(alert,"setInformativeText:",Str(message));Send(alert,"runModal");
    }
}
