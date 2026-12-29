// Count distinct composed pixels within the test window. No screenshots are saved.
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <array>
#include <algorithm>
#include <cstdlib>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <vector>
using Microsoft::WRL::ComPtr;
using Clock = std::chrono::steady_clock;

static void check(HRESULT hr, const char* operation) {
    if (FAILED(hr)) throw std::runtime_error(operation);
}

static int measure(HWND window, int seconds, bool resizing, bool timedChanges, bool trace) {
    SetProcessDPIAware();
    // Missing a desktop-duplication wake coalesces pictures irreversibly.
    // Only the observer thread receives the boost; the application runs normally.
    if (!SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL))
        throw std::runtime_error("Could not schedule the desktop observer");
    RECT client{};
    if (!GetClientRect(window, &client)) throw std::runtime_error("Missing client area");
    POINT point{client.right * 55 / 100, client.bottom / 3};
    ClientToScreen(window, &point);
    const HMONITOR screen = MonitorFromPoint(point, MONITOR_DEFAULTTONULL);
    ComPtr<IDXGIFactory1> factory;
    check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)), "CreateDXGIFactory1");
    ComPtr<IDXGIAdapter1> adapter;
    ComPtr<IDXGIOutput> output;
    DXGI_OUTPUT_DESC desc{};
    for (UINT i = 0; !output; ++i) {
        if (factory->EnumAdapters1(i, adapter.ReleaseAndGetAddressOf()) != S_OK)
            throw std::runtime_error("Target monitor unavailable");
        for (UINT j = 0; adapter->EnumOutputs(j, output.ReleaseAndGetAddressOf()) == S_OK; ++j) {
            check(output->GetDesc(&desc), "GetDesc");
            if (desc.Monitor == screen) break;
            output.Reset();
        }
    }
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    check(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr, 0, nullptr, 0,
          D3D11_SDK_VERSION, &device, nullptr, &context), "D3D11CreateDevice");
    ComPtr<IDXGIOutput1> output1;
    ComPtr<IDXGIOutputDuplication> frames;
    check(output.As(&output1), "IDXGIOutput1");
    check(output1->DuplicateOutput(device.Get(), &frames), "DuplicateOutput");
    const UINT width = resizing ? desc.DesktopCoordinates.right - desc.DesktopCoordinates.left : 96;
    const UINT height = resizing ? 5 : 240, stride = width * 4;
    POINT last{point.x + LONG(width) - 1, point.y + LONG(height) - 1};
    auto visible = [&] {
        return GetAncestor(WindowFromPoint(point), GA_ROOT) == window &&
               GetAncestor(WindowFromPoint(last), GA_ROOT) == window;
    };
    if (!resizing && (!visible() || !PtInRect(&desc.DesktopCoordinates, last)))
        throw std::runtime_error("The test gallery must be visible on one monitor");
    const UINT x = point.x - desc.DesktopCoordinates.left, y = point.y - desc.DesktopCoordinates.top;
    D3D11_BOX region{x, y, 0, x + width, y + height, 1};
    D3D11_TEXTURE2D_DESC texture{};
    texture.Width = width;
    // Keep the black-edge strips and a fixed interior patch in the same GPU
    // copy ring. Resizing the window must not move the interior probe.
    constexpr UINT detailWidth = 96, detailHeight = 24;
    texture.Height = height + (resizing ? detailHeight : 0);
    texture.MipLevels = texture.ArraySize = texture.SampleDesc.Count = 1;
    texture.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    texture.Usage = D3D11_USAGE_STAGING;
    texture.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    // Reading the texture just submitted makes this probe wait for the current
    // GPU frame. Read seven desktop frames behind, and keep their QPC timestamps.
    struct Capture { ComPtr<ID3D11Texture2D> pixels; long long timestamp; UINT sampleWidth; UINT accumulated; };
    std::array<Capture, 8> copies{};
    for (auto& frame : copies)
        check(device->CreateTexture2D(&texture, nullptr, &frame.pixels), "CreateTexture2D");
    size_t queued = 0, consumed = 0;
    std::vector<unsigned char> previous(stride * height);
    std::array<unsigned char, detailWidth * detailHeight * 4> lastDetail{};
    std::vector<int> distinct(seconds), skipped(seconds);
    std::vector<long long> timestamps;
    // Buffer observations until sampling ends so writing the trace cannot
    // delay AcquireNextFrame. A repeated picture is distinct from a lost one.
    struct Sample { long long qpc; UINT accumulated; bool changed; };
    std::vector<Sample> timeline;
    if (trace) timeline.reserve(size_t(seconds) * 500);
    LARGE_INTEGER frequency{};
    QueryPerformanceFrequency(&frequency);
    LARGE_INTEGER startQpc{};
    QueryPerformanceCounter(&startQpc);
    if (timedChanges) printf("qpc %lld\n", frequency.QuadPart);
    puts("ready");
    fflush(stdout);
    auto start = Clock::now();
    bool havePrevious = false;
    unsigned long long wholeBlack = 0, edgeBlack = 0, samples = 0;
    auto readOldest = [&] {
        const auto& frame = copies[consumed++ % copies.size()];
        D3D11_MAPPED_SUBRESOURCE mapped{};
        check(context->Map(frame.pixels.Get(), 0, D3D11_MAP_READ, 0, &mapped), "Map");
        bool changed = false;
        unsigned darkTotal = 0, darkLeft = 0, darkRight = 0;
        bool rim = false;
        for (UINT row = 0; row < height; ++row) {
            auto* src = static_cast<unsigned char*>(mapped.pData) + row * mapped.RowPitch;
            if (resizing) {
                unsigned darkRow = 0;
                for (UINT col = 0; col < frame.sampleWidth; ++col) {
                    const auto* pixel = src + col * 4;
                    if (pixel[0] > 8 || pixel[1] > 8 || pixel[2] > 8) continue;
                    ++darkRow;
                    darkLeft += col < 4;
                    darkRight += col >= frame.sampleWidth - 4;
                }
                darkTotal += darkRow;
                rim |= (row == 0 || row == height - 1) && darkRow >= .98 * frame.sampleWidth;
                continue;
            }
            auto* dst = previous.data() + row * stride;
            changed |= memcmp(src, dst, stride) != 0;
            memcpy(dst, src, stride);
        }
        if (resizing) {
            for (UINT row = 0; row < detailHeight; ++row) {
                const auto* src = static_cast<const unsigned char*>(mapped.pData) + (height + row) * mapped.RowPitch;
                auto* dst = lastDetail.data() + row * detailWidth * 4;
                changed |= memcmp(src, dst, detailWidth * 4) != 0;
                memcpy(dst, src, detailWidth * 4);
            }
        }
        context->Unmap(frame.pixels.Get(), 0);
        if (resizing) {
            ++samples;
            wholeBlack += darkTotal >= .98 * frame.sampleWidth * height;
            edgeBlack += rim || darkLeft >= .97 * 4 * height || darkRight >= .97 * 4 * height;
        }
        const auto elapsed = frame.timestamp - startQpc.QuadPart;
        const auto second = elapsed / frequency.QuadPart;
        if (elapsed >= 0 && second < seconds && havePrevious && changed) {
            ++distinct[second];
            if (timedChanges || (second > 0 && second < seconds - 1)) timestamps.push_back(frame.timestamp);
        }
        if (trace) timeline.push_back({frame.timestamp, frame.accumulated, havePrevious && changed});
        havePrevious = true;
    };
    for (;;) {
        if (Clock::now() - start >= std::chrono::seconds(seconds)) break;
        if (resizing ? GetForegroundWindow() != window : !visible()) {
            HWND covering = resizing ? GetForegroundWindow() : GetAncestor(WindowFromPoint(point), GA_ROOT);
            if (covering == window) covering = GetAncestor(WindowFromPoint(last), GA_ROOT);
            DWORD coveringPid = 0;
            GetWindowThreadProcessId(covering, &coveringPid);
            char name[128]{};
            GetClassNameA(covering, name, sizeof(name));
            fprintf(stderr, "Capture occluded by PID %lu (window class %s).\n", coveringPid, name);
            throw std::runtime_error("The sampled window was covered");
        }
        DXGI_OUTDUPL_FRAME_INFO info{};
        ComPtr<IDXGIResource> resource;
        HRESULT hr = frames->AcquireNextFrame(50, &info, &resource);
        if (hr == DXGI_ERROR_WAIT_TIMEOUT) continue;
        check(hr, "AcquireNextFrame");
        if (info.LastPresentTime.QuadPart) {
            ComPtr<ID3D11Texture2D> desktop;
            check(resource.As(&desktop), "Desktop texture");
            auto& frame = copies[queued++ % copies.size()];
            frame.timestamp = info.LastPresentTime.QuadPart;
            frame.accumulated = info.AccumulatedFrames;
            if (resizing) {
                RECT client{};
                GetClientRect(window, &client);
                MapWindowPoints(window, nullptr, reinterpret_cast<POINT*>(&client), 2);
                RECT visibleClient{};
                if (!IntersectRect(&visibleClient, &client, &desc.DesktopCoordinates))
                    throw std::runtime_error("Client is off screen");
                // Include thin unpainted strips near the edge, inside the actual client.
                const LONG left = visibleClient.left + 6 - desc.DesktopCoordinates.left;
                const LONG top = visibleClient.top + 6 - desc.DesktopCoordinates.top;
                const LONG span = visibleClient.right - visibleClient.left - 13;
                const LONG depth = visibleClient.bottom - visibleClient.top - 13;
                if (span < 24 || depth < 24) throw std::runtime_error("Client too small");
                frame.sampleWidth = static_cast<UINT>(span);
                const UINT patchX = left + 240, patchY = top + 164;
                if (span < 240 + static_cast<LONG>(detailWidth) || depth < 164 + static_cast<LONG>(detailHeight))
                    throw std::runtime_error("Client too small for the fixed gallery probe");
                D3D11_BOX detail{patchX, patchY, 0, patchX + detailWidth, patchY + detailHeight, 1};
                context->CopySubresourceRegion(frame.pixels.Get(), 0, 0, height, 0, desktop.Get(), 0, &detail);
                for (UINT row = 0; row < height; ++row) {
                    UINT cy = static_cast<UINT>(top + depth * row / (height - 1));
                    D3D11_BOX line{static_cast<UINT>(left), cy, 0, static_cast<UINT>(left + span), cy+1, 1};
                    context->CopySubresourceRegion(frame.pixels.Get(), 0, 0, row, 0, desktop.Get(), 0, &line);
                }
            } else {
                context->CopySubresourceRegion(frame.pixels.Get(), 0, 0, 0, 0, desktop.Get(), 0, &region);
            }
            const auto elapsed = frame.timestamp - startQpc.QuadPart;
            const auto second = elapsed / frequency.QuadPart;
            if (elapsed >= 0 && second < seconds && info.AccumulatedFrames > 1)
                skipped[second] += info.AccumulatedFrames - 1;
            if (queued - consumed == copies.size()) readOldest();
        }
        check(frames->ReleaseFrame(), "ReleaseFrame");
    }
    while (consumed < queued) readOldest();
    if (resizing) {
        int combined = 0;
        for (int count : skipped) combined += count;
        printf("{\"frames\":%llu,\"wholeBlack\":%llu,\"edgeBlack\":%llu,\"observerSkipped\":%d,\"interiorChanges\":[",
               samples, wholeBlack, edgeBlack, combined);
        for (int i = 0; i < seconds; ++i) printf("%s%d", i ? "," : "", distinct[i]);
        puts("]}");
        return samples > 30 ? 0 : 1;
    }
    if (timedChanges) {
        for (const auto tick : timestamps) printf("%lld\n", tick);
        return havePrevious ? 0 : 1;
    }
    for (auto count : distinct) printf("%d\n", count);
    for (auto count : skipped) printf("%d\n", count);
    for (size_t i = 1; i < timestamps.size(); ++i)
        printf("%.3f\n", (timestamps[i] - timestamps[i - 1]) * 1000.0 / frequency.QuadPart);
    if (trace) {
        printf("timeline %lld %lld\n", startQpc.QuadPart, frequency.QuadPart);
        puts("qpc,accumulated,changed");
        for (const auto& f : timeline)
            printf("%lld,%u,%d\n", f.qpc, f.accumulated, f.changed ? 1 : 0);
    }
    return havePrevious ? 0 : 1;
}

int main(int argc, char** argv) {
    const bool resizing = argc == 4 && strcmp(argv[3], "--resize") == 0;
    const bool timedChanges = argc == 4 && strcmp(argv[3], "--timestamps") == 0;
    const bool trace = argc == 4 && strcmp(argv[3], "--timeline") == 0;
    if (argc != 3 && !resizing && !timedChanges && !trace) return 2;
    const int seconds = std::atoi(argv[2]);
    if (seconds < 5 || seconds > 180) return 2;
    try {
        return measure(reinterpret_cast<HWND>(static_cast<uintptr_t>(_strtoui64(argv[1], nullptr, 10))), seconds, resizing, timedChanges, trace);
    } catch (const std::exception& error) {
        fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
