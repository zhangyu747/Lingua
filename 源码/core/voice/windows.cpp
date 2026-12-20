#define NOMINMAX
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <wrl/client.h>
#include <cstdio>
#include <fcntl.h>
#include <io.h>
#include <string>
#include <vector>
#include "shortcut_gesture.h"
using Microsoft::WRL::ComPtr;

static void check(HRESULT hr) { if (FAILED(hr)) throw hr; }
static std::wstring identifier(IMMDevice* device) {
    LPWSTR p=nullptr;
    check(device->GetId(&p));
    std::wstring id(p);
    CoTaskMemFree(p);
    return id;
}
static std::string utf8(const wchar_t* str) {
    int size=WideCharToMultiByte(CP_UTF8,0,str,-1,nullptr,0,nullptr,nullptr);
    std::string out(size,0);
    WideCharToMultiByte(CP_UTF8,0,str,-1,out.data(),size,nullptr,nullptr);
    for(char& c:out) if(c=='\t'||c=='\r'||c=='\n')c=' ';
    return out;
}
// The parent owns the pipe. Any input or a broken pipe ends capture/registration.
static bool active() {
    DWORD count=0;
    return PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE),nullptr,0,nullptr,&count,nullptr) && !count;
}
static int list(IMMDeviceEnumerator* api) {
    ComPtr<IMMDeviceCollection> devices;
    check(api->EnumAudioEndpoints(eCapture,DEVICE_STATE_ACTIVE,&devices));
    ComPtr<IMMDevice> def;
    std::wstring primary;
    if(SUCCEEDED(api->GetDefaultAudioEndpoint(eCapture,eConsole,&def)))primary=identifier(def.Get());
    UINT count=0;
    check(devices->GetCount(&count));
    for(UINT i=0;i<count;i++) {
        ComPtr<IMMDevice> dev;
        check(devices->Item(i,&dev));
        auto id=identifier(dev.Get());
        ComPtr<IPropertyStore> store;
        check(dev->OpenPropertyStore(STGM_READ,&store));
        PROPVARIANT v{};
        check(store->GetValue(PKEY_Device_FriendlyName,&v));
        printf("%d\t%s\t%s\n",id==primary,utf8(id.c_str()).c_str(),
            utf8(v.vt==VT_LPWSTR?v.pwszVal:L"Microphone").c_str());
        PropVariantClear(&v);
    }
    return 0;
}
static int capture(IMMDeviceEnumerator* api,const wchar_t* id,unsigned rate,unsigned limit,bool probe=false) {
    if(!probe && (!active() || rate<8000 || rate>48000 || limit<1 || limit>60))return 2;
    ComPtr<IMMDevice> dev;
    if(!*id)check(api->GetDefaultAudioEndpoint(eCapture,eConsole,&dev));
    else {
        HRESULT hr=api->GetDevice(id,&dev);
        if(hr==E_ACCESSDENIED)return 3;
        if(FAILED(hr))return 4;
    }
    DWORD state=0;
    check(dev->GetState(&state));
    if(!(state&DEVICE_STATE_ACTIVE))return 4;
    ComPtr<IMMEndpoint> endpoint;
    check(dev.As(&endpoint));
    EDataFlow flow;
    check(endpoint->GetDataFlow(&flow));
    if(flow!=eCapture)return 4;
    ComPtr<IAudioClient> client;
    check(dev->Activate(__uuidof(IAudioClient),CLSCTX_ALL,nullptr,&client));
    // Read device capabilities only. This path never initializes or starts a capture stream.
    if(probe) {
        WAVEFORMATEX* mix=nullptr;
        check(client->GetMixFormat(&mix));
        printf("%lu %u\n",mix->nSamplesPerSec,mix->nChannels);
        CoTaskMemFree(mix);
        return 0;
    }
    WAVEFORMATEX format{WAVE_FORMAT_PCM,1,rate,rate*2,2,16,0};
    check(client->Initialize(AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM|AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
        1000000,0,&format,nullptr));
    ComPtr<IAudioCaptureClient> reader;
    check(client->GetService(IID_PPV_ARGS(&reader)));
    _setmode(_fileno(stdout),_O_BINARY);
    std::vector<short> samples;
    samples.reserve(rate/5);
    check(client->Start());
    const auto deadline=GetTickCount64()+limit*1000;
    bool running=true;
    while(running) {
        running=active() && GetTickCount64()<deadline;
        UINT frames=0;
        check(reader->GetNextPacketSize(&frames));
        while(frames) {
            BYTE* ptr=nullptr; DWORD flags=0;
            check(reader->GetBuffer(&ptr,&frames,&flags,nullptr,nullptr));
            if(flags&AUDCLNT_BUFFERFLAGS_SILENT)samples.insert(samples.end(),frames,0);
            else {
                auto begin=reinterpret_cast<short*>(ptr);
                samples.insert(samples.end(),begin,begin+frames);
            }
            check(reader->ReleaseBuffer(frames));
            check(reader->GetNextPacketSize(&frames));
        }
        if(!samples.empty() && (!running || samples.size()>=rate/20)) {
            if(fwrite(samples.data(),2,samples.size(),stdout)!=samples.size() || fflush(stdout))break;
            samples.clear();
        }
        if(running)Sleep(8);
    }
    client->Stop();
    return 0;
}
static bool keyHeld(int key) {return (GetAsyncKeyState(key)&0x8000)!=0;}
static unsigned heldModifiers() {
    return (keyHeld(VK_CONTROL)?MOD_CONTROL:0)|(keyHeld(VK_SHIFT)?MOD_SHIFT:0)|
        (keyHeld(VK_MENU)?MOD_ALT:0)|((keyHeld(VK_LWIN)||keyHeld(VK_RWIN))?MOD_WIN:0);
}
static bool validShortcut(unsigned mods,unsigned key) {
    return mods<=15&&(key==VK_XBUTTON1||key==VK_XBUTTON2||key==VK_SPACE||(key>='0'&&key<='9')||
        (key>='A'&&key<='Z')||(key>=VK_F1&&key<=VK_F24&&key!=VK_F12));
}
static HWND focusedGame() {
    DWORD pid=0;
    HWND window=GetForegroundWindow();
    if(!window||!GetWindowThreadProcessId(window,&pid))return nullptr;
    HANDLE process=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);
    if(!process)return nullptr;
    wchar_t file[32768]; DWORD len=32768;
    bool ok=QueryFullProcessImageNameW(process,0,file,&len)!=0;
    CloseHandle(process);
    const wchar_t* name=ok?wcsrchr(file,L'\\'):nullptr;
    return name&&!_wcsicmp(name+1,L"deadlock.exe")&&GetForegroundWindow()==window?window:nullptr;
}
namespace {
using Edge=ShortcutGesture::Edge;
constexpr UINT shortcutEdge=WM_APP+1;
struct GameShortcut {
    unsigned mods,key;
    bool mouse,stopping=false;
    ShortcutGesture gesture;
    DWORD thread=GetCurrentThreadId();
    HWND origin=nullptr;
    DWORD scan=0,flags=0;
    GameShortcut(unsigned m,unsigned k):mods(m),key(k),mouse(k==VK_XBUTTON1||k==VK_XBUTTON2),gesture(keyHeld(static_cast<int>(k))) {}
    void signal(Edge edge) const {
        if(edge!=Edge::none)PostThreadMessageW(thread,shortcutEdge,static_cast<WPARAM>(edge),0);
    }
    void replay() const {
        // Replay a physical tap as two input edges, not as text. The active
        // layout/IME decides what (if anything) a tap means.
        if(stopping||!origin||origin!=GetForegroundWindow()||heldModifiers()!=mods||!active())return;
        INPUT pair[2]{};
        if(mouse) {
            for(auto& event:pair){event.type=INPUT_MOUSE;event.mi.mouseData=key==VK_XBUTTON1?XBUTTON1:XBUTTON2;}
            pair[0].mi.dwFlags=MOUSEEVENTF_XDOWN;
            pair[1].mi.dwFlags=MOUSEEVENTF_XUP;
        } else {
            for(auto& event:pair){
                event.type=INPUT_KEYBOARD;
                if(scan) {event.ki.wScan=static_cast<WORD>(scan);event.ki.dwFlags=KEYEVENTF_SCANCODE;}
                else event.ki.wVk=static_cast<WORD>(key);
                if(flags&LLKHF_EXTENDED)event.ki.dwFlags|=KEYEVENTF_EXTENDEDKEY;
            }
            pair[1].ki.dwFlags|=KEYEVENTF_KEYUP;
        }
        const auto inserted=SendInput(2,pair,sizeof(INPUT));
        if(inserted!=2) {
            // If Windows accepts only the first edge, try to balance it in
            // the original window; do not retry the tap or synthesize text.
            if(inserted==1&&origin==GetForegroundWindow())SendInput(1,pair+1,sizeof(INPUT));
            PostThreadMessageW(thread,shortcutEdge,static_cast<WPARAM>(Edge::tap),0);
        }
    }
    bool input(bool pressed,DWORD scanCode=0,DWORD eventFlags=0) {
        const bool own=gesture.owns(),enabled=!stopping&&active(),chord=heldModifiers()==mods;
        const auto now=GetTickCount64();
        HWND candidate=nullptr;
        if(!own&&pressed&&enabled&&chord)candidate=focusedGame();
        const bool same=origin&&origin==GetForegroundWindow();
        const auto r=gesture.input(pressed,same,enabled&&(own||candidate),chord,now);
        if(!own&&r.consume) {origin=candidate;scan=scanCode;flags=eventFlags;}
        if(r.edge==Edge::tap)replay();
        else signal(r.edge);
        if(!gesture.owns())origin=nullptr;
        return r.consume;
    }
    void tick() {
        signal(gesture.tick(origin&&origin==GetForegroundWindow(),!stopping,heldModifiers()==mods,GetTickCount64()).edge);
        if(!gesture.owns())origin=nullptr;
    }
};
GameShortcut* gameShortcut=nullptr;
// The hook exists only during an active game-chat binding. Ignore all but
// that binding's configured physical key, and never collect or log input.
LRESULT CALLBACK gameKeyboard(int code,WPARAM msg,LPARAM data) {
    if(code==HC_ACTION&&gameShortcut) {
        const auto& e=*reinterpret_cast<const KBDLLHOOKSTRUCT*>(data);
        if(e.vkCode==gameShortcut->key&&!(e.flags&LLKHF_INJECTED)&&
            (msg==WM_KEYDOWN||msg==WM_KEYUP||msg==WM_SYSKEYDOWN||msg==WM_SYSKEYUP)&&
            gameShortcut->input(msg==WM_KEYDOWN||msg==WM_SYSKEYDOWN,e.scanCode,e.flags))return 1;
    }
    return CallNextHookEx(nullptr,code,msg,data);
}
LRESULT CALLBACK gameMouse(int code,WPARAM msg,LPARAM data) {
    if(code==HC_ACTION&&gameShortcut&&(msg==WM_XBUTTONDOWN||msg==WM_XBUTTONUP)) {
        const auto& e=*reinterpret_cast<const MSLLHOOKSTRUCT*>(data);
        const auto button=gameShortcut->key==VK_XBUTTON1?XBUTTON1:XBUTTON2;
        if(HIWORD(e.mouseData)==button&&!(e.flags&LLMHF_INJECTED)&&
            gameShortcut->input(msg==WM_XBUTTONDOWN))return 1;
    }
    return CallNextHookEx(nullptr,code,msg,data);
}
int gamekey(unsigned mods,unsigned key) {
    if(!active()||!validShortcut(mods,key))return 2;
    MSG msg;
    PeekMessageW(&msg,nullptr,0,0,PM_NOREMOVE); // initialize this thread's queue
    GameShortcut state(mods,key);
    gameShortcut=&state;
    HHOOK hook=SetWindowsHookExW(state.mouse?WH_MOUSE_LL:WH_KEYBOARD_LL,
        state.mouse?gameMouse:gameKeyboard,GetModuleHandleW(nullptr),0);
    if(!hook){gameShortcut=nullptr;return 10;}
    puts("ready");fflush(stdout);
    ULONGLONG drainUntil=0;
    for(;;) {
        if(!state.stopping&&!active()){
            state.stopping=true;
            drainUntil=GetTickCount64()+65000;
        }
        state.tick();
        if(state.stopping&&(!state.gesture.owns()||GetTickCount64()>=drainUntil))break;
        MsgWaitForMultipleObjects(0,nullptr,FALSE,state.gesture.owns()?8:50,QS_ALLINPUT);
        while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)){
            if(msg.message!=shortcutEdge||state.stopping)continue;
            const auto edge=static_cast<Edge>(msg.wParam);
            const char* line=edge==Edge::down?"down":edge==Edge::up?"up":edge==Edge::cancel?"cancel":"tap-failed";
            puts(line);fflush(stdout);
        }
    }
    UnhookWindowsHookEx(hook);
    gameShortcut=nullptr;
    return 0;
}
}
static int hotkey(unsigned mods,unsigned key) {
    const bool mouse=key==VK_XBUTTON1||key==VK_XBUTTON2;
    if(!active()||!validShortcut(mods,key))return 2;
    // Standalone development-only listener; game input uses gamekey above.
    if(!mouse&&!RegisterHotKey(nullptr,1,mods|MOD_NOREPEAT,key))return 9;
    bool previous=keyHeld(static_cast<int>(key)),down=false;
    puts("ready");fflush(stdout);
    while(active()){
        MsgWaitForMultipleObjects(0,nullptr,FALSE,(mouse||down)?10:200,QS_ALLINPUT);
        MSG msg;
        while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)){
            if(msg.message==WM_HOTKEY&&!down){down=true;puts("down");fflush(stdout);}
        }
        const bool pressed=keyHeld(static_cast<int>(key));
        if(mouse&&pressed&&!previous&&heldModifiers()==mods){down=true;puts("down");fflush(stdout);}
        previous=pressed;
        if(down&&(!pressed||(heldModifiers()&mods)!=mods)){down=false;puts("up");fflush(stdout);}
    }
    if(!mouse)UnregisterHotKey(nullptr,1);
    return 0;
}
int wmain(int argc,wchar_t** argv) {
    try {
        if(argc==4 && !wcscmp(argv[1],L"gamekey"))return gamekey(_wtoi(argv[2]),_wtoi(argv[3]));
        if(argc==4 && !wcscmp(argv[1],L"hotkey"))return hotkey(_wtoi(argv[2]),_wtoi(argv[3]));
        check(CoInitializeEx(nullptr,COINIT_MULTITHREADED));
        ComPtr<IMMDeviceEnumerator> api;
        check(CoCreateInstance(__uuidof(MMDeviceEnumerator),nullptr,CLSCTX_ALL,IID_PPV_ARGS(&api)));
        if(argc==2 && !wcscmp(argv[1],L"devices"))return list(api.Get());
        if(argc==3 && !wcscmp(argv[1],L"probe"))return capture(api.Get(),argv[2],0,0,true);
        if(argc==5 && !wcscmp(argv[1],L"record"))return capture(api.Get(),argv[2],_wtoi(argv[3]),_wtoi(argv[4]));
        return 2;
    } catch(HRESULT hr) {
        if(hr==E_ACCESSDENIED)return 3;
        if(hr==HRESULT_FROM_WIN32(ERROR_NOT_FOUND) || hr==AUDCLNT_E_DEVICE_INVALIDATED)return 4;
        if(hr==AUDCLNT_E_UNSUPPORTED_FORMAT)return 5;
        if(hr==AUDCLNT_E_DEVICE_IN_USE)return 6;
        return 7;
    }
}
