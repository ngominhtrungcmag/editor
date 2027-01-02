import { describe, expect, it } from "vitest";

import { diagnoseBlenderRender } from "./blender-diagnostics";

describe("diagnoseBlenderRender", () => {
  it("finds the disk error in a shot log behind the upstream failure summary", () => {
    const message = "fold could not be drawn: frames/full/log/fold-first.log";
    const result = diagnoseBlenderRender({
      message,
      log: `${message}\nOSError: [Errno 28] No space left on device: 'frames/full/fold/00001.png'`,
      shot: "fold",
    });

    expect(result.title).toBe("Render storage is full");
    expect(result.advice).toContain("free up space");
    expect(result.cpuRetry).toBeUndefined();
  });

  it.each([
    "Error: System is out of GPU memory",
    "CUDA error: Out of memory in cuMemAlloc(&device_pointer, size)",
    "Error: Out of memory in CUDA queue enqueue (INTEGRATOR_SHADE_SURFACE)",
    "Error: Cycles: GPU out of memory",
  ])("offers a manual CPU retry for a Cycles GPU memory failure: %s", (message) => {
    const result = diagnoseBlenderRender({ message, log: "", shot: null });

    expect(result.title).toBe("GPU memory ran out");
    expect(result.advice).toContain("Cycles");
    expect(result.cpuRetry).toBe(true);
  });

  it.each([
    "Error: Failed to initialize CUDA runtime (Error loading the CUDA library)",
    "Error: Failed to load OptiX kernel from '/tmp/kernel.ptx' (OPTIX_ERROR_INVALID_PTX)",
    "Error: HIP backend requires AMD RDNA graphics card or up, but found gfx900.",
    "Error: Command buffer not completed. status = 5. (Integrator.kernel):\nError Domain=MTLCommandBufferErrorDomain Code=2",
  ])("offers a manual CPU retry for a Cycles backend failure: %s", (message) => {
    const result = diagnoseBlenderRender({ message, log: "", shot: null });

    expect(result.title).toBe("Cycles GPU backend failed");
    expect(result.cpuRetry).toBe(true);
  });

  it.each([
    ["Error: System is out of GPU and shared host memory", "GPU and system memory ran out"],
    ["MemoryError", "System memory ran out"],
    ["terminate called after throwing an instance of 'std::bad_alloc'", "System memory ran out"],
    ["OSError: [Errno 12] Cannot allocate memory", "System memory ran out"],
    ["Malloc returns null: len=1048576 in buffer, total 536870912", "System memory ran out"],
  ])("does not recommend CPU retry when system RAM is involved: %s", (message, title) => {
    const result = diagnoseBlenderRender({ message, log: "Cycles device: Metal", shot: null });

    expect(result.title).toBe(title);
    expect(result.advice).toContain("RAM");
    expect(result.cpuRetry).toBeUndefined();
  });

  it("prioritizes the system RAM error when both GPU and RAM errors are logged", () => {
    const result = diagnoseBlenderRender({
      message: "fold could not be drawn: frames/full/log/fold-first.log",
      log: "Error: System is out of GPU memory\nOSError: [Errno 12] Cannot allocate memory",
      shot: "fold",
    });

    expect(result.title).toBe("System memory ran out");
    expect(result.cpuRetry).toBeUndefined();
  });

  it.each([
    ["Error: Out of memory", "Render ran out of memory"],
    ["Error: GPU out of memory", "GPU memory ran out"],
    ["Error: EEVEE: GPU out of memory", "GPU memory ran out"],
    ["Error: EGL_NOT_INITIALIZED", "Graphics backend failed"],
    ["Shadow buffer full", "Shadow buffer is full"],
    ["Shadow buffer full\nError: Out of memory", "Render ran out of memory"],
  ])("avoids CPU retry without a Cycles GPU failure: %s", (message, title) => {
    const result = diagnoseBlenderRender({ message, log: "", shot: "intro" });

    expect(result.title).toBe(title);
    expect(result.cpuRetry).toBeUndefined();
  });

  it.each([
    ["Blender was not found: install it from blender.org, or set BLENDER to the program", "Render program is missing"],
    ["FileNotFoundError: [Errno 2] No such file or directory: 'ffmpeg'", "Render program is missing"],
    ["ModuleNotFoundError: No module named 'numpy'", "Python module is missing"],
    ["RuntimeError: Error: Cannot read '/films/assets/metal.png': No such file or directory", "Render file is missing or unreadable"],
    ["RuntimeError: Error: Cannot read '/films/assets/metal.png': unsupported image format", "Render file is missing or unreadable"],
    ['OSError: Python file "scenes/fold.py" could not be opened: Permission denied', "Render file is missing or unreadable"],
    ["no cut.json here: run cut.py first (scripts/film_clock.py)", "Film cut list is missing"],
  ])("suggests a relevant next step without offering CPU retry: %s", (message, title) => {
    const result = diagnoseBlenderRender({ message, log: "", shot: null });

    expect(result.title).toBe(title);
    expect(result.advice).toBeTruthy();
    expect(result.cpuRetry).toBeUndefined();
  });

  it("points to the affected shot and log when the upstream summary has no cause", () => {
    const message = "could not be drawn: fold (frames/glance/log)";
    const result = diagnoseBlenderRender({ message, log: message, shot: "fold" });

    expect(result.title).toBe("Blender render failed");
    expect(result.advice).toContain("fold");
    expect(result.advice).toContain("render log");
    expect(result.cpuRetry).toBeUndefined();
  });

  it("suggests checking the log and trying a preview when there is no shot or known cause", () => {
    const result = diagnoseBlenderRender({ message: "The render stopped without saying why.", log: "", shot: null });

    expect(result.title).toBe("Blender render failed");
    expect(result.advice).toContain("render log");
    expect(result.advice).toContain("preview");
    expect(result.cpuRetry).toBeUndefined();
  });
});
