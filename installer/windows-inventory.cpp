#define WINVER 0x0501
#define _WIN32_WINNT 0x0501
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <wbemidl.h>
#include <commdlg.h>
#include <shellapi.h>

// Keep the executable independent of the Visual C++ and .NET runtimes.
extern "C" void* __cdecl memset(void* target, int value, size_t length) {
    volatile unsigned char* cursor = (volatile unsigned char*)target;
    while (length--) *cursor++ = (unsigned char)value;
    return target;
}
extern "C" void* __cdecl memcpy(void* target, const void* source, size_t length) {
    volatile unsigned char* output = (volatile unsigned char*)target;
    const volatile unsigned char* input = (const volatile unsigned char*)source;
    while (length--) *output++ = *input++;
    return target;
}

struct Text {
    WCHAR* data;
    DWORD size;
    DWORD capacity;
    bool ok;
    void initialize() { data = NULL; size = capacity = 0; ok = true; }
    void release() { if (data) HeapFree(GetProcessHeap(), 0, data); initialize(); }
    void add(const WCHAR* value) {
        if (!ok || !value) return;
        DWORD length = lstrlenW(value);
        if (length > 4000000 || size > 4000000 - length) { ok = false; return; }
        if (size + length + 1 > capacity) {
            DWORD next = (size + length + 1) * 2 + 1024;
            WCHAR* replacement = (WCHAR*)HeapAlloc(GetProcessHeap(), 0, next * sizeof(WCHAR));
            if (!replacement) { ok = false; return; }
            if (data) { CopyMemory(replacement, data, size * sizeof(WCHAR)); HeapFree(GetProcessHeap(), 0, data); }
            data = replacement; capacity = next;
        }
        CopyMemory(data + size, value, length * sizeof(WCHAR));
        size += length; data[size] = 0;
    }
    void quote(const WCHAR* value) {
        add(L"\"");
        if (value) for (const WCHAR* p = value; *p; ++p) {
            WCHAR unit[8]; unit[0] = *p; unit[1] = 0;
            if (*p == L'"') add(L"\\\"");
            else if (*p == L'\\') add(L"\\\\");
            else if (*p < 32) { wsprintfW(unit, L"\\u%04x", (unsigned int)*p); add(unit); }
            else add(unit);
        }
        add(L"\"");
    }
};

struct Result { Text report; Text json; };
struct Category { const WCHAR* name; const WCHAR* label; const WCHAR* fields; };
static Category categories[] = {
    { L"Win32_ComputerSystem", L"电脑型号与内存", L"Manufacturer,Model,Name,TotalPhysicalMemory" },
    { L"Win32_OperatingSystem", L"操作系统（内存字段单位 KB）", L"Caption,Version,CSDVersion,OSArchitecture,TotalVisibleMemorySize,FreePhysicalMemory,InstallDate" },
    { L"Win32_Processor", L"CPU（ProcessorId 是 CPU 标识）", L"Name,Manufacturer,ProcessorId,NumberOfCores,NumberOfLogicalProcessors,AddressWidth,MaxClockSpeed" },
    { L"Win32_BaseBoard", L"主板", L"Manufacturer,Product,SerialNumber" },
    { L"Win32_DiskDrive", L"物理硬盘（Size 单位为字节）", L"Model,DeviceID,SerialNumber,Size,InterfaceType,MediaType,PNPDeviceID" },
    { L"Win32_PhysicalMedia", L"硬盘序列号补充", L"Tag,SerialNumber" },
    { L"Win32_LogicalDisk", L"本地存储卷（容量单位为字节）", L"DeviceID,VolumeName,FileSystem,Size,FreeSpace" },
    { L"Win32_PhysicalMemory", L"内存条（Capacity 单位为字节，Speed 为 MHz）", L"DeviceLocator,BankLabel,Capacity,MemoryType,Speed,Manufacturer,PartNumber,SerialNumber" },
    { L"Win32_PhysicalMemoryArray", L"内存插槽", L"MemoryDevices,MaxCapacity" },
    { L"Win32_NetworkAdapter", L"物理网卡（Speed 单位为 bit/s）", L"Index,Name,Manufacturer,MACAddress,Speed,NetConnectionStatus,PNPDeviceID" },
    { L"Win32_NetworkAdapterConfiguration", L"物理网卡地址与 DNS", L"Index,Description,MACAddress,IPAddress,IPSubnet,DNSServerSearchOrder,DHCPEnabled,DHCPServer" },
    { L"Win32_VideoController", L"显卡与当前显示模式", L"Name,AdapterRAM,DriverVersion,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate" },
    { L"Win32_DesktopMonitor", L"显示器", L"Name,MonitorManufacturer,ScreenWidth,ScreenHeight,PNPDeviceID" }
};

static HWND mainWindow, reportControl, statusControl, scanButton, exportButton;
static Result* currentResult;
static volatile LONG cancelled;
static bool busy, closing;
static int physicalIndexes[256];
static unsigned int physicalCount;

static bool valueOf(IWbemClassObject* object, const WCHAR* field, Text& text) {
    VARIANT value; VariantInit(&value);
    if (FAILED(object->Get(field, 0, &value, NULL, NULL)) || value.vt == VT_NULL || value.vt == VT_EMPTY) {
        VariantClear(&value); return false;
    }
    if ((value.vt & VT_ARRAY) && value.parray && SafeArrayGetDim(value.parray) == 1) {
        LONG lower, upper;
        SafeArrayGetLBound(value.parray, 1, &lower); SafeArrayGetUBound(value.parray, 1, &upper);
        if ((value.vt & VT_TYPEMASK) == VT_BSTR && upper - lower < 1024) {
            for (LONG index = lower; index <= upper; ++index) {
                BSTR item = NULL;
                if (SUCCEEDED(SafeArrayGetElement(value.parray, &index, &item))) {
                    if (index > lower) text.add(L", ");
                    text.add(item); SysFreeString(item);
                }
            }
        }
    } else {
        VARIANT converted; VariantInit(&converted);
        if (SUCCEEDED(VariantChangeType(&converted, &value, 0, VT_BSTR))) text.add(converted.bstrVal);
        VariantClear(&converted);
    }
    VariantClear(&value);
    return text.size != 0;
}

static int indexOf(IWbemClassObject* object) {
    VARIANT value, converted; VariantInit(&value); VariantInit(&converted);
    int index = -1;
    if (SUCCEEDED(object->Get(L"Index", 0, &value, NULL, NULL)) && SUCCEEDED(VariantChangeType(&converted, &value, 0, VT_I4))) index = converted.lVal;
    VariantClear(&converted); VariantClear(&value); return index;
}

static bool includeObject(IWbemClassObject* object, const WCHAR* category) {
    if (lstrcmpW(category, L"Win32_LogicalDisk") == 0) {
        VARIANT value; VariantInit(&value);
        bool include = SUCCEEDED(object->Get(L"DriveType", 0, &value, NULL, NULL)) && value.vt == VT_I4 && (value.lVal == 2 || value.lVal == 3);
        VariantClear(&value); return include;
    }
    if (lstrcmpW(category, L"Win32_NetworkAdapter") == 0) {
        Text pnp; pnp.initialize(); valueOf(object, L"PNPDeviceID", pnp);
        bool include = pnp.data && (CompareStringW(LOCALE_INVARIANT, NORM_IGNORECASE, pnp.data, 4, L"PCI\\", 4) == CSTR_EQUAL ||
            CompareStringW(LOCALE_INVARIANT, NORM_IGNORECASE, pnp.data, 4, L"USB\\", 4) == CSTR_EQUAL ||
            CompareStringW(LOCALE_INVARIANT, NORM_IGNORECASE, pnp.data, 6, L"PCMCIA", 6) == CSTR_EQUAL);
        if (include && physicalCount < 256) physicalIndexes[physicalCount++] = indexOf(object);
        pnp.release(); return include;
    }
    if (lstrcmpW(category, L"Win32_NetworkAdapterConfiguration") == 0) {
        int index = indexOf(object);
        for (unsigned int i = 0; i < physicalCount; ++i) if (physicalIndexes[i] >= 0 && physicalIndexes[i] == index) return true;
        return false;
    }
    return true;
}

static void collectCategory(IWbemServices* services, Category& category, Result* result, bool comma) {
    Text query; query.initialize(); query.add(L"SELECT * FROM "); query.add(category.name);
    BSTR language = SysAllocString(L"WQL"), statement = SysAllocString(query.data);
    IEnumWbemClassObject* enumeration = NULL;
    HRESULT status = services->ExecQuery(language, statement, WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY, NULL, &enumeration);
    SysFreeString(language); SysFreeString(statement); query.release();
    if (comma) result->json.add(L",\r\n");
    result->json.quote(category.name); result->json.add(L": {\"rows\":[");
    result->report.add(L"\r\n【"); result->report.add(category.label); result->report.add(L"】\r\n");
    unsigned int count = 0; DWORD started = GetTickCount();
    while (SUCCEEDED(status) && enumeration && !InterlockedCompareExchange(&cancelled, 0, 0)) {
        IWbemClassObject* object = NULL; ULONG returned = 0;
        status = enumeration->Next(1000, 1, &object, &returned);
        if (GetTickCount() - started > 20000 || count >= 256) { if (object) object->Release(); status = WBEM_E_TIMED_OUT; break; }
        if (!returned) { if (status == WBEM_S_TIMEDOUT) continue; break; }
        if (!includeObject(object, category.name)) { object->Release(); continue; }
        if (count++) result->json.add(L",");
        result->json.add(L"{"); result->report.add(L"--------------------\r\n");
        const WCHAR* cursor = category.fields; bool fieldComma = false;
        while (*cursor) {
            WCHAR field[96]; unsigned int length = 0;
            while (*cursor && *cursor != L',' && length < 95) field[length++] = *cursor++;
            field[length] = 0; if (*cursor == L',') ++cursor;
            Text value; value.initialize(); bool found = valueOf(object, field, value);
            if (fieldComma) result->json.add(L","); fieldComma = true;
            result->json.quote(field); result->json.add(L":");
            if (found) result->json.quote(value.data); else result->json.add(L"null");
            result->report.add(field); result->report.add(L"  ");
            result->report.add(found ? value.data : L"未读取到"); result->report.add(L"\r\n"); value.release();
        }
        result->json.add(L"}"); object->Release();
    }
    if (enumeration) enumeration->Release();
    result->json.add(L"],\"complete\":"); result->json.add(FAILED(status) ? L"false" : L"true");
    if (FAILED(status)) { WCHAR code[24]; wsprintfW(code, L"0x%08x", (unsigned int)status); result->json.add(L",\"errorCode\":"); result->json.quote(code); }
    result->json.add(L"}");
    if (!count) result->report.add(L"未读取到记录。\r\n");
    if (FAILED(status)) result->report.add(L"该项目读取失败或超时，已保留其他检测结果。\r\n");
}

static Result* collectReport() {
    Result* result = (Result*)HeapAlloc(GetProcessHeap(), 0, sizeof(Result));
    if (!result) return NULL;
    result->report.initialize(); result->json.initialize(); physicalCount = 0;
    result->report.add(L"硬件检测兼容版\r\n本地检测结果，可导出 JSON 报告。\r\n数字和标识按 WMI 原始值保留；缺失值不会作为 0。\r\n");
    result->json.add(L"{\"schema\":\"hw-tool-legacy-wmi-1\",\"hardware\":{");
    HRESULT initialized = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    IWbemLocator* locator = NULL; IWbemServices* services = NULL;
    HRESULT status = initialized;
    if (SUCCEEDED(status)) {
        CoInitializeSecurity(NULL, -1, NULL, NULL, RPC_C_AUTHN_LEVEL_DEFAULT, RPC_C_IMP_LEVEL_IMPERSONATE, NULL, EOAC_NONE, NULL);
        status = CoCreateInstance(CLSID_WbemLocator, NULL, CLSCTX_INPROC_SERVER, IID_IWbemLocator, (void**)&locator);
    }
    if (SUCCEEDED(status)) {
        BSTR space = SysAllocString(L"ROOT\\CIMV2");
        status = locator->ConnectServer(space, NULL, NULL, NULL, 0, NULL, NULL, &services); SysFreeString(space);
    }
    if (SUCCEEDED(status)) status = CoSetProxyBlanket(services, RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE, NULL,
        RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, NULL, EOAC_NONE);
    if (SUCCEEDED(status)) {
        for (unsigned int i = 0; i < sizeof(categories) / sizeof(categories[0]); ++i) {
            if (InterlockedCompareExchange(&cancelled, 0, 0)) break;
            collectCategory(services, categories[i], result, i != 0);
        }
    } else result->report.add(L"无法连接本机 WMI，请确认 Windows Management Instrumentation 服务正在运行。\r\n");
    result->json.add(L"},\"connected\":"); result->json.add(SUCCEEDED(status) ? L"true}" : L"false}");
    if (services) services->Release(); if (locator) locator->Release();
    if (SUCCEEDED(initialized)) CoUninitialize();
    return result;
}

static DWORD WINAPI scanWorker(void*) {
    Result* result = collectReport();
    if (!PostMessageW(mainWindow, WM_APP + 1, 0, (LPARAM)result) && result) {
        result->report.release(); result->json.release(); HeapFree(GetProcessHeap(), 0, result);
    }
    return 0;
}

static bool saveReport(const WCHAR* filename, Result* result) {
    if (!result || !result->json.ok || !result->json.data) return false;
    int length = WideCharToMultiByte(CP_UTF8, 0, result->json.data, result->json.size, NULL, 0, NULL, NULL);
    char* bytes = (char*)HeapAlloc(GetProcessHeap(), 0, length);
    if (!bytes) return false;
    WideCharToMultiByte(CP_UTF8, 0, result->json.data, result->json.size, bytes, length, NULL, NULL);
    HANDLE file = CreateFileW(filename, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    DWORD written = 0; bool saved = file != INVALID_HANDLE_VALUE && WriteFile(file, bytes, length, &written, NULL) && written == (DWORD)length;
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file); HeapFree(GetProcessHeap(), 0, bytes);
    return saved;
}

static void exportReport() {
    if (!currentResult || !currentResult->json.ok) return;
    WCHAR filename[MAX_PATH]; lstrcpyW(filename, L"硬件检测报告.json");
    OPENFILENAMEW dialog; ZeroMemory(&dialog, sizeof(dialog));
    dialog.lStructSize = sizeof(dialog); dialog.hwndOwner = mainWindow;
    dialog.lpstrFilter = L"JSON report (*.json)\0*.json\0\0"; dialog.lpstrFile = filename;
    dialog.nMaxFile = MAX_PATH; dialog.lpstrDefExt = L"json"; dialog.Flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST;
    if (!GetSaveFileNameW(&dialog)) return;
    bool saved = saveReport(filename, currentResult);
    MessageBoxW(mainWindow, saved ? L"检测报告已保存。" : L"保存失败，请检查文件路径和写入权限。", L"硬件检测", saved ? MB_OK : MB_OK | MB_ICONERROR);
}

static LRESULT CALLBACK windowProcedure(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    if (message == WM_SIZE) {
        RECT bounds; GetClientRect(window, &bounds);
        MoveWindow(reportControl, 16, 52, bounds.right - 32, bounds.bottom - 98, TRUE);
        MoveWindow(statusControl, 16, bounds.bottom - 34, bounds.right - 32, 24, TRUE); return 0;
    }
    if (message == WM_COMMAND && LOWORD(wparam) == 102) { exportReport(); return 0; }
    if (message == WM_COMMAND && LOWORD(wparam) == 101 && !busy) {
        busy = true; InterlockedExchange(&cancelled, 0); EnableWindow(scanButton, FALSE); EnableWindow(exportButton, FALSE);
        SetWindowTextW(statusControl, L"正在读取本机硬件，请稍候…");
        HANDLE worker = CreateThread(NULL, 0, scanWorker, NULL, 0, NULL);
        if (worker) CloseHandle(worker);
        else { busy = false; EnableWindow(scanButton, TRUE); SetWindowTextW(statusControl, L"无法开始检测，请重新启动程序。"); }
        return 0;
    }
    if (message == WM_APP + 1) {
        busy = false;
        if (currentResult) { currentResult->report.release(); currentResult->json.release(); HeapFree(GetProcessHeap(), 0, currentResult); }
        currentResult = (Result*)lparam;
        if (closing) { DestroyWindow(window); return 0; }
        SetWindowTextW(reportControl, currentResult && currentResult->report.data ? currentResult->report.data : L"读取失败，请重新检测。");
        EnableWindow(scanButton, TRUE); EnableWindow(exportButton, currentResult && currentResult->json.ok);
        SetWindowTextW(statusControl, L"本地检测完成。此兼容采集端提供查看和导出。"); return 0;
    }
    if (message == WM_CLOSE) {
        if (busy) { closing = true; InterlockedExchange(&cancelled, 1); ShowWindow(window, SW_HIDE); }
        else DestroyWindow(window);
        return 0;
    }
    if (message == WM_DESTROY) { PostQuitMessage(0); return 0; }
    return DefWindowProcW(window, message, wparam, lparam);
}

extern "C" void __cdecl LegacyMain() {
    int argumentCount = 0;
    WCHAR** arguments = CommandLineToArgvW(GetCommandLineW(), &argumentCount);
    if (arguments && argumentCount == 3 && lstrcmpW(arguments[1], L"--export") == 0) {
        Result* result = collectReport();
        bool saved = saveReport(arguments[2], result);
        ExitProcess(saved ? 0 : 1);
    }
    if (arguments) LocalFree(arguments);
    HINSTANCE instance = GetModuleHandleW(NULL);
    WNDCLASSW type; ZeroMemory(&type, sizeof(type));
    type.lpfnWndProc = windowProcedure; type.hInstance = instance; type.lpszClassName = L"HwToolLegacyInventory";
    type.hCursor = LoadCursorW(NULL, IDC_ARROW); type.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    RegisterClassW(&type);
    mainWindow = CreateWindowExW(0, type.lpszClassName, L"硬件检测兼容版", WS_OVERLAPPEDWINDOW,
        CW_USEDEFAULT, CW_USEDEFAULT, 900, 680, NULL, NULL, instance, NULL);
    if (!mainWindow) ExitProcess(1);
    scanButton = CreateWindowW(L"BUTTON", L"重新检测", WS_CHILD | WS_VISIBLE | WS_TABSTOP, 16, 12, 120, 30, mainWindow, (HMENU)101, instance, NULL);
    exportButton = CreateWindowW(L"BUTTON", L"导出检测报告", WS_CHILD | WS_VISIBLE | WS_TABSTOP, 148, 12, 150, 30, mainWindow, (HMENU)102, instance, NULL);
    reportControl = CreateWindowExW(WS_EX_CLIENTEDGE, L"EDIT", L"", WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_HSCROLL |
        ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | ES_AUTOHSCROLL, 16, 52, 850, 530, mainWindow, NULL, instance, NULL);
    SendMessageW(reportControl, EM_SETLIMITTEXT, 4000000, 0);
    statusControl = CreateWindowW(L"STATIC", L"", WS_CHILD | WS_VISIBLE, 16, 600, 850, 24, mainWindow, NULL, instance, NULL);
    HFONT font = (HFONT)GetStockObject(DEFAULT_GUI_FONT);
    SendMessageW(scanButton, WM_SETFONT, (WPARAM)font, TRUE); SendMessageW(exportButton, WM_SETFONT, (WPARAM)font, TRUE);
    SendMessageW(reportControl, WM_SETFONT, (WPARAM)font, TRUE); SendMessageW(statusControl, WM_SETFONT, (WPARAM)font, TRUE);
    ShowWindow(mainWindow, SW_SHOW); UpdateWindow(mainWindow); PostMessageW(mainWindow, WM_COMMAND, 101, 0);
    MSG message;
    while (GetMessageW(&message, NULL, 0, 0) > 0) { TranslateMessage(&message); DispatchMessageW(&message); }
    ExitProcess(0);
}
