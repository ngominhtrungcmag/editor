type BlenderRenderError = { message: string; log: string; shot: string | null };
type BlenderRenderDiagnosis = { title: string; advice: string; cpuRetry?: true };

const missingProgram = [
  /\b(?:blender|ffmpeg|ffprobe|python3?)(?:\.exe)? (?:was )?not found\b/i,
  /\b(?:blender|ffmpeg|ffprobe|python3?)(?:\.exe)?\s*:\s*(?:command not found|not found|no such file or directory)\b/i,
  /no such file or directory:\s*['"](?:[^'"\r\n]*[/\\])?(?:blender|ffmpeg|ffprobe|python3?(?:\.\d+)?)(?:\.exe)?['"]/i,
  /\bspawn (?:blender|ffmpeg|ffprobe|python3?)(?:\.exe)? ENOENT\b/i,
];
const missingFile = [
  /\b(?:no such file or directory|FileNotFoundError|ENOENT|unable to open (?:a )?file)\b/i,
  /\bCannot read ['"]|\bPython file "[^"\r\n]+" could not be opened:/i,
];

// Cycles device errors: DEVICE=cpu does not change EEVEE or the browser renderer.
const cyclesGpuMemory = [
  /\bsystem is out of GPU memory\b/i,
  /\b(?:CUDA|OPTIX|HIP)_ERROR_OUT_OF_MEMORY\b/i,
  /\b(?:CUDA|OptiX|HIP|oneAPI) (?:error:\s*)?out of memory\b/i,
  /\bout of memory in (?:CUDA|HIP) queue\b/i,
  /\bCycles:\s*(?:GPU out of memory|out of (?:GPU|device) memory)\b/i,
];
const cyclesBackendFailure = [
  /\bfailed to (?:initialize|load|get|create|configure|retain|build) (?:an? )?(?:CUDA|OptiX|HIP) (?:runtime|device handle|context|kernel|acceleration structure)\b/i,
  /\b(?:CUDA|OptiX|HIP) (?:backend requires|kernel compilation failed|binary kernel .* not found)\b/i,
  /\bCUDA nvcc compiler not found\b/i,
  /\boneAPI (?:queue initialization error|kernels? loading: got a runtime exception)\b/i,
  /\b(?:CUDA|OPTIX|HIP)_ERROR_(?:NO_DEVICE|NOT_INITIALIZED|INSUFFICIENT_DRIVER|SYSTEM_DRIVER_MISMATCH|UNSUPPORTED_ABI_VERSION)\b/i,
  /\bcommand buffer not completed[^\r\n]*(?:\r?\n[^\r\n]*)?\bMTLCommandBufferErrorDomain\b/i,
];

export function diagnoseBlenderRender(error: BlenderRenderError): BlenderRenderDiagnosis {
  const output = `${error.message}\n${error.log}`;

  if (/\b(?:ENOSPC|no space left on device|disk (?:is )?full|disk quota exceeded|not enough room: free some first)\b/i.test(output)) {
    return {
      title: "Render storage is full",
      advice: "Check the drive holding the film folder and free up space there before retrying. Check the system temporary drive if the log points there.",
    };
  }
  if (/\bout of (?:GPU and (?:shared )?(?:host|system)|device and host) memory\b/i.test(output)) {
    return {
      title: "GPU and system memory ran out",
      advice: "Close other apps to free RAM, or lower the render resolution and reduce texture sizes or scene detail before retrying.",
    };
  }
  if (/\b(?:MemoryError|std::bad_alloc|ENOMEM|Errno 12|malloc returns null|out of (?:system|host) (?:memory|RAM)|system ran out of memory)\b/i.test(output)) {
    return {
      title: "System memory ran out",
      advice: "Close other apps to free RAM, or try a lower-resolution preview or a simpler scene.",
    };
  }

  const hasCyclesGpuMemory = cyclesGpuMemory.some((pattern) => pattern.test(output));
  if (hasCyclesGpuMemory || /\b(?:out of (?:GPU|device|video) memory|(?:GPU|VRAM) (?:is )?(?:out of memory|exhausted|full))\b/i.test(output)) {
    return {
      title: "GPU memory ran out",
      advice: hasCyclesGpuMemory
        ? "Reduce texture sizes, render resolution, or scene detail. You can also try CPU rendering for this Cycles shot."
        : "Reduce texture sizes, render resolution, or scene detail, then try a preview.",
      ...(hasCyclesGpuMemory ? { cpuRetry: true } : {}),
    };
  }
  if (cyclesBackendFailure.some((pattern) => pattern.test(output))) {
    return {
      title: "Cycles GPU backend failed",
      advice: "Check Blender’s GPU support and graphics driver. You can also try CPU rendering for this Cycles shot.",
      cpuRetry: true,
    };
  }
  if (/\b(?:EGL_NOT_INITIALIZED|EGL_BAD_(?:ALLOC|CONTEXT|DISPLAY)|failed to (?:create|initialize) (?:an? )?(?:EGL|OpenGL|Vulkan|Metal|GPU) (?:context|device))\b/i.test(output)) {
    return {
      title: "Graphics backend failed",
      advice: "Check that this Blender build can use the machine’s graphics device and driver, then try a preview.",
    };
  }

  if (missingProgram.some((pattern) => pattern.test(output))) {
    return {
      title: "Render program is missing",
      advice: "Use Check setup in the Blender tab to verify that the program named in the log is installed and available to Orbital.",
    };
  }
  if (/\b(?:ModuleNotFoundError|ImportError:\s*No module named)\b/i.test(output)) {
    return {
      title: "Python module is missing",
      advice: "Check the module named in the log and which Python environment reported it. If it is a film or skill module, check that the source files are still in place.",
    };
  }
  if (/\bno cut\.json here\b/i.test(output)) {
    return {
      title: "Film cut list is missing",
      advice: "Check that the film folder still contains its cut.json. Restore the file from the film source before retrying.",
    };
  }
  if (missingFile.some((pattern) => pattern.test(output))) {
    return {
      title: "Render file is missing or unreadable",
      advice: "Check the path named in the log. Restore the file, correct its path, or confirm it is readable and in a supported format before retrying.",
    };
  }
  if (/\b(?:out of memory|cannot allocate memory)\b/i.test(output)) {
    return {
      title: "Render ran out of memory",
      advice: "Check the render log for the device that ran out of memory. Try a lower-resolution preview or reduce scene detail.",
    };
  }
  if (/\b(?:shadow buffer full|memory for shadows was full)\b/i.test(output)) {
    return {
      title: "Shadow buffer is full",
      advice: "Try fewer lights that cast shadows, or raise the shot’s shadow pool in render.json if the GPU has room.",
    };
  }

  return {
    title: "Blender render failed",
    advice: error.shot
      ? `Check the render log for “${error.shot}” and fix the first error before trying a preview again.`
      : "Check the render log for the first error. If it gives no cause, try a preview and check whether it stops at the same point.",
  };
}
