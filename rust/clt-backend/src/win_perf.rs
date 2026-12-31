//! Small PDH query wrapper for values that sysinfo does not expose:
//! GPU dedicated-memory usage and physical-disk throughput.

#[derive(Clone, Copy, Debug, Default)]
pub struct PerfSample {
    pub gpu_dedicated_bytes: Option<u64>,
    pub disk_read_bps: f64,
    pub disk_write_bps: f64,
}

#[cfg(windows)]
use windows::core::PCWSTR;

#[cfg(windows)]
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhGetFormattedCounterValue, PdhOpenQueryW, PDH_FMT_COUNTERVALUE, PDH_FMT_COUNTERVALUE_ITEM_W,
    PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
};

#[cfg(windows)]
pub struct PerfSampler {
    query: PDH_HQUERY,
    gpu_memory: Option<PDH_HCOUNTER>,
    disk_read: Option<PDH_HCOUNTER>,
    disk_write: Option<PDH_HCOUNTER>,
}

#[cfg(not(windows))]
pub struct PerfSampler;

impl PerfSampler {
    pub fn new() -> Option<Self> {
        #[cfg(windows)]
        unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut query) != 0 {
                return None;
            }
            let gpu_memory = add_counter(query, r"\GPU Adapter Memory(*)\Dedicated Usage");
            let disk_read = add_counter(query, r"\PhysicalDisk(_Total)\Disk Read Bytes/sec");
            let disk_write = add_counter(query, r"\PhysicalDisk(_Total)\Disk Write Bytes/sec");
            let _ = PdhCollectQueryData(query);
            Some(Self { query, gpu_memory, disk_read, disk_write })
        }
        #[cfg(not(windows))]
        {
            None
        }
    }

    pub fn sample(&mut self) -> PerfSample {
        #[cfg(windows)]
        {
            let _ = unsafe { PdhCollectQueryData(self.query) };
            let gpu_dedicated_bytes = self.gpu_memory.and_then(|counter| unsafe { array_max(counter) });
            PerfSample {
                gpu_dedicated_bytes,
                disk_read_bps: self.disk_read.and_then(|counter| unsafe { scalar_double(counter) }).unwrap_or(0.0),
                disk_write_bps: self.disk_write.and_then(|counter| unsafe { scalar_double(counter) }).unwrap_or(0.0),
            }
        }
        #[cfg(not(windows))]
        {
            PerfSample::default()
        }
    }
}

#[cfg(windows)]
impl Drop for PerfSampler {
    fn drop(&mut self) {
        unsafe {
            for counter in [self.gpu_memory, self.disk_read, self.disk_write].into_iter().flatten() {
                let _ = windows::Win32::System::Performance::PdhRemoveCounter(counter);
            }
            let _ = PdhCloseQuery(self.query);
        }
    }
}

#[cfg(windows)]
unsafe fn add_counter(query: PDH_HQUERY, path: &str) -> Option<PDH_HCOUNTER> {
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut counter = PDH_HCOUNTER::default();
    let status = unsafe { PdhAddEnglishCounterW(query, PCWSTR::from_raw(wide.as_ptr()), 0, &mut counter) };
    (status == 0 && counter.0 != std::ptr::null_mut()).then_some(counter)
}

#[cfg(windows)]
unsafe fn scalar_double(counter: PDH_HCOUNTER) -> Option<f64> {
    let mut value = PDH_FMT_COUNTERVALUE::default();
    let status = unsafe { PdhGetFormattedCounterValue(counter, PDH_FMT_DOUBLE, None, &mut value) };
    if status != 0 || value.CStatus != 0 {
        return None;
    }
    Some(unsafe { value.Anonymous.doubleValue })
}

#[cfg(windows)]
unsafe fn array_max(counter: PDH_HCOUNTER) -> Option<u64> {
    let mut size = 0u32;
    let mut count = 0u32;
    let first = unsafe { PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, None) };
    if size == 0 || count == 0 {
        return None;
    }
    let _ = first;
    let mut buffer = vec![0u64; (size as usize + 7) / 8 + 1];
    let status = unsafe {
        PdhGetFormattedCounterArrayW(
            counter,
            PDH_FMT_DOUBLE,
            &mut size,
            &mut count,
            Some(buffer.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W),
        )
    };
    if status != 0 || count == 0 {
        return None;
    }
    let items = unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const PDH_FMT_COUNTERVALUE_ITEM_W, count as usize) };
    let max = items
        .iter()
        .filter_map(|item| {
            let value = unsafe { item.FmtValue.Anonymous.doubleValue };
            (item.FmtValue.CStatus == 0 && value.is_finite() && value >= 0.0).then_some(value)
        })
        .fold(0.0f64, f64::max);
    (max > 0.0).then_some(max as u64)
}
