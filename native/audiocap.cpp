// audiocap.exe —— 字幕软件的原生助手
// 用法:
//   audiocap.exe --list-windows [--exclude-pid N]     输出可见窗口 JSON（按 z 序，最上层在前）
//   audiocap.exe --capture --pid N                    抓取该进程（含子进程）的音频，输出 16k/mono/s16le PCM 到 stdout
//   audiocap.exe --probe --pid N                      只验证能否激活进程回环，成功退出码 0
//
// 原理: WASAPI 进程级 loopback（Windows 10 2004+），VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK。

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <dwmapi.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <propsys.h>
#include <propvarutil.h>
#include <wrl/client.h>
#include <wrl/implements.h>

#include <fcntl.h>
#include <io.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;
using Microsoft::WRL::ClassicCom;

static const int kSampleRate = 16000;

// ---------------------------------------------------------------- 工具

static std::string WideToUtf8(const std::wstring& w) {
  if (w.empty()) return std::string();
  int len = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
  std::string out(len, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &out[0], len, nullptr, nullptr);
  return out;
}

static std::string JsonEscape(const std::string& s) {
  std::string o;
  o.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"': o += "\\\""; break;
      case '\\': o += "\\\\"; break;
      case '\b': o += "\\b"; break;
      case '\f': o += "\\f"; break;
      case '\n': o += "\\n"; break;
      case '\r': o += "\\r"; break;
      case '\t': o += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          snprintf(buf, sizeof(buf), "\\u%04x", c);
          o += buf;
        } else {
          o += (char)c;
        }
    }
  }
  return o;
}

// ---------------------------------------------------------------- 窗口毛玻璃（可调透明度）

// SetWindowCompositionAttribute 是未公开接口，但 Win11 上仍可用，
// 相比系统亚克力（着色过重、几乎不透明），它能自定义模糊与底色透明度。
enum ACCENT_STATE : DWORD {
  ACCENT_DISABLED = 0,
  ACCENT_ENABLE_GRADIENT = 1,
  ACCENT_ENABLE_TRANSPARENTGRADIENT = 2,
  ACCENT_ENABLE_BLURBEHIND = 3,
  ACCENT_ENABLE_ACRYLICBLURBEHIND = 4,
};

struct ACCENT_POLICY {
  DWORD AccentState;
  DWORD AccentFlags;
  DWORD GradientColor; // ABGR
  DWORD AnimationId;
};

struct WINDOWCOMPOSITIONATTRIBDATA {
  DWORD Attrib;
  PVOID pvData;
  SIZE_T cbData;
};

static const DWORD WCA_ACCENT_POLICY = 19;

static int ApplyGlass(HWND hwnd, DWORD argb, bool enable, DWORD state = ACCENT_ENABLE_ACRYLICBLURBEHIND) {
  HMODULE user32 = GetModuleHandleW(L"user32.dll");
  if (!user32) return 20;
  auto fn = (BOOL(WINAPI*)(HWND, WINDOWCOMPOSITIONATTRIBDATA*))GetProcAddress(
      user32, "SetWindowCompositionAttribute");
  if (!fn) {
    fprintf(stderr, "no SetWindowCompositionAttribute\n");
    return 21;
  }

  ACCENT_POLICY policy{};
  policy.AccentState = enable ? state : ACCENT_DISABLED;
  policy.AccentFlags = 2;
  // ABGR: 输入为 AARRGGBB
  DWORD a = (argb >> 24) & 0xFF;
  DWORD r = (argb >> 16) & 0xFF;
  DWORD g = (argb >> 8) & 0xFF;
  DWORD b = argb & 0xFF;
  policy.GradientColor = (a << 24) | (b << 16) | (g << 8) | r;
  policy.AnimationId = 0;

  WINDOWCOMPOSITIONATTRIBDATA data{};
  data.Attrib = WCA_ACCENT_POLICY;
  data.pvData = &policy;
  data.cbData = sizeof(policy);

  if (!fn(hwnd, &data)) {
    fprintf(stderr, "SetWindowCompositionAttribute failed: %lu\n", GetLastError());
    return 22;
  }
  return 0;
}

// DWM 圆角：1=直角 2=圆角 3=小圆角
static int ApplyRound(HWND hwnd, int pref) {
  DWORD v = (DWORD)pref;
  HRESULT hr = DwmSetWindowAttribute(hwnd, 33 /*DWMWA_WINDOW_CORNER_PREFERENCE*/, &v, sizeof(v));
  if (FAILED(hr)) {
    fprintf(stderr, "DwmSetWindowAttribute(corner) failed: 0x%08lX\n", (unsigned long)hr);
    return 23;
  }
  return 0;
}

// 常驻模式：从 stdin 读命令，避免频繁起进程
static int Serve() {
  char line[512];
  while (fgets(line, sizeof(line), stdin)) {
    char cmd[32] = {0};
    if (sscanf(line, "%31s", cmd) != 1) continue;

    if (!strcmp(cmd, "glass")) {
      unsigned long long h = 0;
      char color[32] = {0};
      int st = 4;
      int n = sscanf(line, "%*s %llu %31s %d", &h, color, &st);
      if (n >= 2) {
        ApplyGlass((HWND)(uintptr_t)h, (DWORD)strtoul(color, nullptr, 16), true, (DWORD)(n >= 3 ? st : 4));
      }
    } else if (!strcmp(cmd, "off")) {
      unsigned long long h = 0;
      if (sscanf(line, "%*s %llu", &h) == 1) ApplyGlass((HWND)(uintptr_t)h, 0, false);
    } else if (!strcmp(cmd, "round")) {
      unsigned long long h = 0;
      int pref = 2;
      if (sscanf(line, "%*s %llu %d", &h, &pref) == 2) ApplyRound((HWND)(uintptr_t)h, pref);
    } else if (!strcmp(cmd, "quit")) {
      break;
    }
    fputs("ok\n", stdout);
    fflush(stdout);
  }
  return 0;
}

// ---------------------------------------------------------------- 窗口枚举

struct WinInfo {
  HWND hwnd;
  DWORD pid;
  std::wstring title;
  std::wstring exe;
  std::wstring exePath;
  std::wstring cls;
  int width;
  int height;
  bool minimized;
};

static DWORD g_excludePid = 0;

static BOOL CALLBACK EnumWindowsProc(HWND hwnd, LPARAM lParam) {
  auto* list = reinterpret_cast<std::vector<WinInfo>*>(lParam);

  if (!IsWindowVisible(hwnd)) return TRUE;
  if (GetAncestor(hwnd, GA_ROOT) != hwnd) return TRUE;

  int titleLen = GetWindowTextLengthW(hwnd);
  if (titleLen <= 0) return TRUE;

  // 跳过被 DWM 隐藏的窗口（UWP 挂起、切换虚拟桌面后遗留）
  DWORD cloaked = 0;
  if (SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked != 0) {
    return TRUE;
  }

  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (pid == 0 || pid == g_excludePid) return TRUE;

  wchar_t cls[256] = {0};
  GetClassNameW(hwnd, cls, 255);
  std::wstring clsName(cls);
  // 桌面 / 任务栏 / 托盘 等外壳窗口不是可捕获目标
  if (clsName == L"Progman" || clsName == L"WorkerW" || clsName == L"Shell_TrayWnd" ||
      clsName == L"Shell_SecondaryTrayWnd" || clsName == L"Windows.UI.Core.CoreWindow") {
    return TRUE;
  }
  // 输入法的候选条 / 输入窗口
  if (clsName == L"IME" || clsName == L"MSCTFIME UI" || clsName == L"MSCTFIMEUI" ||
      clsName == L"Default IME" || clsName == L"Chrome_IMEWindow" || clsName == L"CicMarshalWnd") {
    return TRUE;
  }

  // 浮层（桌宠、悬浮球、输入法候选条、各种 HUD）的共同特征：
  // 不进任务栏、不抢焦点。真正的程序主窗口不会同时带这两种扩展样式。
  LONG exStyle = GetWindowLongW(hwnd, GWL_EXSTYLE);
  bool appWin = (exStyle & WS_EX_APPWINDOW) != 0;
  if (!appWin && ((exStyle & WS_EX_NOACTIVATE) || (exStyle & WS_EX_TOOLWINDOW))) {
    return TRUE;
  }

  bool minimized = IsIconic(hwnd) != 0;
  int w = 0;
  int h = 0;
  if (minimized) {
    // 最小化后 GetWindowRect 拿到的往往不是真实尺寸，用还原位置的矩形判断
    WINDOWPLACEMENT wp{};
    wp.length = sizeof(wp);
    if (GetWindowPlacement(hwnd, &wp)) {
      w = wp.rcNormalPosition.right - wp.rcNormalPosition.left;
      h = wp.rcNormalPosition.bottom - wp.rcNormalPosition.top;
    }
  } else {
    RECT rc{};
    if (GetWindowRect(hwnd, &rc)) {
      w = rc.right - rc.left;
      h = rc.bottom - rc.top;
    }
  }
  if (w < 60 || h < 40) return TRUE;

  std::wstring exeName;
  std::wstring exePath;
  HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (proc) {
    wchar_t path[MAX_PATH * 2] = {0};
    DWORD sz = MAX_PATH * 2;
    if (QueryFullProcessImageNameW(proc, 0, path, &sz)) {
      std::wstring full(path);
      exePath = full;
      size_t slash = full.find_last_of(L"\\/");
      exeName = (slash == std::wstring::npos) ? full : full.substr(slash + 1);
    }
    CloseHandle(proc);
  }

  wchar_t title[1024] = {0};
  GetWindowTextW(hwnd, title, 1023);

  WinInfo info;
  info.hwnd = hwnd;
  info.pid = pid;
  info.title = title;
  info.exe = exeName;
  info.exePath = exePath;
  info.cls = clsName;
  info.width = w;
  info.height = h;
  info.minimized = minimized;
  list->push_back(info);
  return TRUE;
}

static int ListWindows() {
  std::vector<WinInfo> list;
  EnumWindows(EnumWindowsProc, reinterpret_cast<LPARAM>(&list));

  printf("[");
  for (size_t i = 0; i < list.size(); ++i) {
    const auto& w = list[i];
    if (i) printf(",");
    printf("{\"hwnd\":%llu,\"pid\":%lu,\"title\":\"%s\",\"exe\":\"%s\",\"path\":\"%s\",\"cls\":\"%s\",\"w\":%d,\"h\":%d,\"minimized\":%s}",
           (unsigned long long)(uintptr_t)w.hwnd, (unsigned long)w.pid,
           JsonEscape(WideToUtf8(w.title)).c_str(),
           JsonEscape(WideToUtf8(w.exe)).c_str(),
           JsonEscape(WideToUtf8(w.exePath)).c_str(),
           JsonEscape(WideToUtf8(w.cls)).c_str(),
           w.width, w.height, w.minimized ? "true" : "false");
  }
  printf("]\n");
  return 0;
}

// ---------------------------------------------------------------- 进程回环激活

class ActivationHandler
    : public RuntimeClass<RuntimeClassFlags<ClassicCom>, IActivateAudioInterfaceCompletionHandler,
                          IAgileObject> {
 public:
  HANDLE done = nullptr;
  HRESULT hr = E_FAIL;
  ComPtr<IAudioClient> client;

  STDMETHOD(ActivateCompleted)
  (IActivateAudioInterfaceAsyncOperation* op) override {
    HRESULT activateHr = E_FAIL;
    ComPtr<IUnknown> punk;
    HRESULT callHr = op->GetActivateResult(&activateHr, &punk);
    if (SUCCEEDED(callHr) && SUCCEEDED(activateHr) && punk) {
      punk.As(&client);
      hr = client ? S_OK : E_NOINTERFACE;
    } else {
      hr = FAILED(callHr) ? callHr : activateHr;
    }
    if (done) SetEvent(done);
    return S_OK;
  }
};

static HRESULT ActivateProcessLoopback(DWORD pid, ComPtr<IAudioClient>& outClient) {
  AUDIOCLIENT_ACTIVATION_PARAMS params{};
  params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = pid;
  params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;

  PROPVARIANT pv;
  PropVariantInit(&pv);
  pv.vt = VT_BLOB;
  pv.blob.cbSize = sizeof(params);
  pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

  auto handler = Make<ActivationHandler>();
  if (!handler) return E_OUTOFMEMORY;
  handler->done = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (!handler->done) return HRESULT_FROM_WIN32(GetLastError());

  ComPtr<IActivateAudioInterfaceAsyncOperation> asyncOp;
  HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
                                           &pv, handler.Get(), &asyncOp);
  if (SUCCEEDED(hr)) {
    WaitForSingleObject(handler->done, 5000);
    hr = handler->hr;
  }
  CloseHandle(handler->done);
  if (SUCCEEDED(hr)) outClient = handler->client;
  return hr;
}

static bool ProcessAlive(DWORD pid) {
  HANDLE p = OpenProcess(SYNCHRONIZE, FALSE, pid);
  if (!p) return false;
  bool alive = WaitForSingleObject(p, 0) == WAIT_TIMEOUT;
  CloseHandle(p);
  return alive;
}

static int Capture(DWORD pid, bool probeOnly) {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr) && hr != RPC_E_CHANGED_MODE) return 10;

  ComPtr<IAudioClient> client;
  hr = ActivateProcessLoopback(pid, client);
  if (FAILED(hr) || !client) {
    fprintf(stderr, "activate failed: 0x%08lX\n", (unsigned long)hr);
    return 11;
  }

  WAVEFORMATEX fmt{};
  fmt.wFormatTag = WAVE_FORMAT_PCM;
  fmt.nChannels = 1;
  fmt.nSamplesPerSec = kSampleRate;
  fmt.wBitsPerSample = 16;
  fmt.nBlockAlign = (WORD)(fmt.nChannels * fmt.wBitsPerSample / 8);
  fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;
  fmt.cbSize = 0;

  DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

  // 先试 16k/mono（最省事，识别端直接可用）
  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 200000, 0, &fmt, nullptr);
  bool nativeFormat = false;
  WAVEFORMATEX* mix = nullptr;
  if (FAILED(hr)) {
    // 退回设备混音格式，交给上层重采样
    hr = client->GetMixFormat(&mix);
    if (FAILED(hr) || !mix) {
      fprintf(stderr, "initialize failed: 0x%08lX\n", (unsigned long)hr);
      return 12;
    }
    fmt = *mix;
    hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                            AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                                AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                            200000, 0, mix, nullptr);
    if (FAILED(hr)) {
      fprintf(stderr, "initialize failed: 0x%08lX\n", (unsigned long)hr);
      return 12;
    }
    nativeFormat = true;
  }

  ComPtr<IAudioCaptureClient> capture;
  hr = client->GetService(IID_PPV_ARGS(&capture));
  if (FAILED(hr) || !capture) {
    fprintf(stderr, "getservice failed: 0x%08lX\n", (unsigned long)hr);
    return 13;
  }

  hr = client->Start();
  if (FAILED(hr)) {
    fprintf(stderr, "start failed: 0x%08lX\n", (unsigned long)hr);
    return 14;
  }

  if (probeOnly) {
    Sleep(300);
    client->Stop();
    return 0;
  }

  // 音频流之外的元信息走 stderr，方便上层判断格式
  fprintf(stderr, "format: rate=%lu ch=%u bits=%u native=%d\n", (unsigned long)fmt.nSamplesPerSec,
          (unsigned)fmt.nChannels, (unsigned)fmt.wBitsPerSample, nativeFormat ? 1 : 0);
  fflush(stderr);

  _setmode(_fileno(stdout), _O_BINARY);

  std::vector<BYTE> zeros;
  DWORD lastAliveCheck = GetTickCount();
  bool running = true;

  while (running) {
    UINT32 packetSize = 0;
    hr = capture->GetNextPacketSize(&packetSize);
    if (FAILED(hr)) break;

    bool gotAny = false;
    while (packetSize > 0) {
      BYTE* data = nullptr;
      UINT32 frames = 0;
      DWORD pflags = 0;
      hr = capture->GetBuffer(&data, &frames, &pflags, nullptr, nullptr);
      if (FAILED(hr)) {
        running = false;
        break;
      }
      UINT32 bytes = frames * fmt.nBlockAlign;
      if (bytes > 0) {
        gotAny = true;
        if (pflags & AUDCLNT_BUFFERFLAGS_SILENT) {
          if (zeros.size() < bytes) zeros.assign(bytes, 0);
          fwrite(zeros.data(), 1, bytes, stdout);
        } else if (data) {
          fwrite(data, 1, bytes, stdout);
        }
      }
      capture->ReleaseBuffer(frames);
      if (FAILED(capture->GetNextPacketSize(&packetSize))) {
        running = false;
        break;
      }
    }

    if (gotAny) fflush(stdout);

    DWORD now = GetTickCount();
    if (now - lastAliveCheck > 1000) {
      lastAliveCheck = now;
      if (!ProcessAlive(pid)) break;
    }
    if (!gotAny) Sleep(8);
  }

  client->Stop();
  fflush(stdout);
  if (mix) CoTaskMemFree(mix);
  return 0;
}

// ---------------------------------------------------------------- 入口

int main(int argc, char** argv) {
  bool listMode = false;
  bool captureMode = false;
  bool probeMode = false;
  bool glassOff = false;
  DWORD pid = 0;
  unsigned long long glassHwnd = 0;
  DWORD glassColor = 0xCCFFFFFF;

  bool serveMode = false;
  for (int i = 1; i < argc; ++i) {
    if (strcmp(argv[i], "--serve") == 0) {
      serveMode = true;
    } else if (strcmp(argv[i], "--list-windows") == 0) {
      listMode = true;
    } else if (strcmp(argv[i], "--capture") == 0) {
      captureMode = true;
    } else if (strcmp(argv[i], "--probe") == 0) {
      probeMode = true;
    } else if (strcmp(argv[i], "--glass") == 0 && i + 1 < argc) {
      glassHwnd = _strtoui64(argv[++i], nullptr, 10);
    } else if (strcmp(argv[i], "--glass-color") == 0 && i + 1 < argc) {
      glassColor = (DWORD)strtoul(argv[++i], nullptr, 16);
    } else if (strcmp(argv[i], "--glass-off") == 0) {
      glassOff = true;
    } else if (strcmp(argv[i], "--pid") == 0 && i + 1 < argc) {
      pid = (DWORD)strtoul(argv[++i], nullptr, 10);
    } else if (strcmp(argv[i], "--exclude-pid") == 0 && i + 1 < argc) {
      g_excludePid = (DWORD)strtoul(argv[++i], nullptr, 10);
    }
  }

  if (serveMode) return Serve();
  if (glassHwnd != 0) return ApplyGlass((HWND)(uintptr_t)glassHwnd, glassColor, !glassOff);
  if (listMode) {
    SetConsoleOutputCP(CP_UTF8);
    return ListWindows();
  }
  if (captureMode && pid != 0) return Capture(pid, false);
  if (probeMode && pid != 0) return Capture(pid, true);

  fprintf(stderr,
          "usage: audiocap --list-windows [--exclude-pid N] | --capture --pid N | --probe --pid N\n");
  return 2;
}
