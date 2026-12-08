// screengrab.exe —— 给「自绘毛玻璃」用的屏幕区域截取器
//
// 为什么不用 Electron 的 desktopCapturer：那条路每次都要走整屏捕获 + PNG 编码，
// 12fps 会把主进程压死。这里用 GDI 只抓一小块、顺便降到 1/div 分辨率（模糊本来
// 就吃掉细节，完全看不出差别），单帧成本 1ms 以内。
//
// 几何参数不放在命令行里，而是每帧从一个 cfg 文本文件读（"x y w h div fps"），
// 这样窗口移动/缩放时只改文件内容，不用重启进程。
//
// 帧写成 BMP（未压缩，Chromium 能直接解码），先写 .tmp 再原子替换，
// 读端永远读不到半张图。
//
// 用法：screengrab.exe --cfg <cfg> --out <bmp> --parent <pid>
#include <windows.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

static bool ProcessAlive(DWORD pid) {
  if (!pid) return true;
  HANDLE h = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return false;
  DWORD code = 0;
  bool alive = GetExitCodeProcess(h, &code) && code == STILL_ACTIVE;
  CloseHandle(h);
  return alive;
}

struct Cfg {
  int x = 0, y = 0, w = 0, h = 0, div = 4, fps = 12;
};

// wstring -> UTF-8（cfg 路径会在 fopen_s 里用，必须是窄字符）
static std::string Narrow(const std::wstring& s) {
  if (s.empty()) return std::string();
  int n = WideCharToMultiByte(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0, nullptr, nullptr);
  std::string out((size_t)n, '\0');
  WideCharToMultiByte(CP_UTF8, 0, s.c_str(), (int)s.size(), &out[0], n, nullptr, nullptr);
  return out;
}

static bool ReadCfg(const char* path, Cfg& c) {
  FILE* f = nullptr;
  if (fopen_s(&f, path, "rb") != 0 || !f) return false;
  int x = 0, y = 0, w = 0, h = 0, div = 4, fps = 12;
  int n = fscanf_s(f, "%d %d %d %d %d %d", &x, &y, &w, &h, &div, &fps);
  fclose(f);
  if (n < 4 || w <= 0 || h <= 0) return false;
  if (div < 1) div = 1;
  if (div > 8) div = 8;
  if (fps <= 0) fps = 12;
  if (fps > 30) fps = 30;
  c.x = x;
  c.y = y;
  c.w = w;
  c.h = h;
  c.div = div;
  c.fps = fps;
  return true;
}

static bool WriteBmp(const wchar_t* outPath, int w, int h, const void* bits) {
  BITMAPFILEHEADER fh = {};
  BITMAPINFOHEADER ih = {};
  ih.biSize = sizeof(ih);
  ih.biWidth = w;
  ih.biHeight = h; // 正数 = 自下而上，和 DIB 的记忆布局一致
  ih.biPlanes = 1;
  ih.biBitCount = 32;
  ih.biCompression = BI_RGB;
  ih.biSizeImage = (DWORD)w * h * 4;
  fh.bfType = 0x4D42; // "BM"
  fh.bfOffBits = sizeof(fh) + sizeof(ih);
  fh.bfSize = fh.bfOffBits + ih.biSizeImage;

  std::wstring tmp = std::wstring(outPath) + L".tmp";
  FILE* f = nullptr;
  if (_wfopen_s(&f, tmp.c_str(), L"wb") != 0 || !f) return false;
  fwrite(&fh, sizeof(fh), 1, f);
  fwrite(&ih, sizeof(ih), 1, f);
  fwrite(bits, ih.biSizeImage, 1, f);
  fclose(f);
  // 原子替换，读端不会读到写了一半的文件
  return MoveFileExW(tmp.c_str(), outPath, MOVEFILE_REPLACE_EXISTING) != 0;
}

int wmain(int argc, wchar_t** argv) {
  // 必须 DPI 感知：否则在 150% 缩放下拿到的坐标会被系统虚拟化，抓错位置
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  std::wstring cfgPath, outPath;
  DWORD parent = 0;
  for (int i = 1; i < argc; i++) {
    if (wcscmp(argv[i], L"--cfg") == 0 && i + 1 < argc) cfgPath = argv[++i];
    else if (wcscmp(argv[i], L"--out") == 0 && i + 1 < argc) outPath = argv[++i];
    else if (wcscmp(argv[i], L"--parent") == 0 && i + 1 < argc) parent = (DWORD)_wtoi(argv[++i]);
  }
  if (cfgPath.empty() || outPath.empty()) {
    fwprintf(stderr, L"usage: screengrab.exe --cfg <cfg> --out <bmp> [--parent pid]\n");
    return 2;
  }

  Cfg c;
  std::string cfgUtf8 = Narrow(cfgPath);
  if (!ReadCfg(cfgUtf8.c_str(), c)) return 3;

  HDC screen = GetDC(nullptr);
  if (!screen) return 4;

  HDC srcDC = CreateCompatibleDC(screen);
  HBITMAP srcBmp = nullptr;
  int srcW = 0, srcH = 0;

  // 目标 DIB：直接拿像素指针，省一次 GetDIBits
  HDC dstDC = CreateCompatibleDC(screen);
  HBITMAP dstBmp = nullptr;
  void* dstBits = nullptr;
  int dstW = 0, dstH = 0;

  auto ensureSurfaces = [&](int w, int h, int div) -> bool {
    if (w != srcW || h != srcH) {
      if (srcBmp) DeleteObject(srcBmp);
      srcBmp = CreateCompatibleBitmap(screen, w, h);
      if (!srcBmp) return false;
      SelectObject(srcDC, srcBmp);
      srcW = w;
      srcH = h;
    }
    int dw = (w + div - 1) / div;
    int dh = (h + div - 1) / div;
    if (dw != dstW || dh != dstH || !dstBmp) {
      if (dstBmp) DeleteObject(dstBmp);
      BITMAPINFO bi = {};
      bi.bmiHeader.biSize = sizeof(bi.bmiHeader);
      bi.bmiHeader.biWidth = dw;
      bi.bmiHeader.biHeight = dh;
      bi.bmiHeader.biPlanes = 1;
      bi.bmiHeader.biBitCount = 32;
      bi.bmiHeader.biCompression = BI_RGB;
      dstBmp = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &dstBits, nullptr, 0);
      if (!dstBmp) return false;
      SelectObject(dstDC, dstBmp);
      dstW = dw;
      dstH = dh;
    }
    return true;
  };

  SetStretchBltMode(dstDC, HALFTONE);
  SetBrushOrgEx(dstDC, 0, 0, nullptr);

  Cfg last = c;
  if (!ensureSurfaces(c.w, c.h, c.div)) return 5;

  const char* cfgA = cfgUtf8.c_str();

  for (;;) {
    if (!ProcessAlive(parent)) break;

    Cfg next;
    if (ReadCfg(cfgA, next)) {
      if (next.w != last.w || next.h != last.h || next.div != last.div) {
        if (!ensureSurfaces(next.w, next.h, next.div)) {
          Sleep(200);
          continue;
        }
      }
      c = next;
      last = next;
    }

    // 抓屏。CAPTUREBLT 让分层窗口/DComp 内容也能拿到
    if (BitBlt(srcDC, 0, 0, c.w, c.h, screen, c.x, c.y, SRCCOPY | CAPTUREBLT)) {
      SetStretchBltMode(dstDC, HALFTONE);
      SetBrushOrgEx(dstDC, 0, 0, nullptr);
      StretchBlt(dstDC, 0, 0, dstW, dstH, srcDC, 0, 0, c.w, c.h, SRCCOPY);
      WriteBmp(outPath.c_str(), dstW, dstH, dstBits);
    }

    Sleep((DWORD)(1000 / (c.fps > 0 ? c.fps : 12)));
  }

  if (srcBmp) DeleteObject(srcBmp);
  if (dstBmp) DeleteObject(dstBmp);
  DeleteDC(srcDC);
  DeleteDC(dstDC);
  ReleaseDC(nullptr, screen);
  return 0;
}
