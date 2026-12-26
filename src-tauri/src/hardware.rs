use serde::{Deserialize, Serialize};
use std::process::Command;
use sysinfo::{CpuRefreshKind, MemoryRefreshKind, RefreshKind, System};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HardwareTelemetry {
    pub cpu_name: String,
    pub ram_total_mb: u64,
    pub ram_used_mb: u64,
    pub gpu_name: Option<String>,
    pub vram_total_mb: Option<u64>,
    pub vram_used_mb: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GpuDeviceOption {
    pub id: String,
    pub label: String,
    pub vram_total_mb: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FitStatus {
    FitsVram,
    PartialOffload,
    TooLarge,
}

pub fn parse_nvidia_smi_csv(output: &str) -> Option<(String, u64, u64)> {
    output.lines().find_map(|line| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        // Split from the right so GPU names containing commas still parse cleanly.
        let mut parts = trimmed.rsplitn(3, ',');
        let used_str = parts.next()?.trim();
        let total_str = parts.next()?.trim();
        let name = parts.next()?.trim();
        if name.is_empty() {
            return None;
        }
        let total_mb = total_str.parse::<u64>().ok()?;
        let used_mb = used_str.parse::<u64>().ok()?;
        Some((name.to_string(), total_mb, used_mb))
    })
}

pub fn compute_vram_fit(
    model_size_mb: u64,
    vram_total_mb: Option<u64>,
    ram_total_mb: u64,
) -> FitStatus {
    if let Some(vram) = vram_total_mb {
        // Leave ~15% VRAM headroom for KV cache and OS compositor overhead.
        let vram_budget = vram.saturating_mul(85) / 100;
        if model_size_mb <= vram_budget {
            return FitStatus::FitsVram;
        }
    }

    let combined_budget = vram_total_mb
        .unwrap_or(0)
        .saturating_add(ram_total_mb)
        .saturating_mul(75)
        / 100;
    if model_size_mb <= combined_budget {
        FitStatus::PartialOffload
    } else {
        FitStatus::TooLarge
    }
}

fn query_nvidia_smi() -> Option<(String, u64, u64)> {
    let mut cmd = Command::new("nvidia-smi");
    cmd.args([
        "--query-gpu=name,memory.total,memory.used",
        "--format=csv,noheader,nounits",
    ]);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8(output.stdout).ok()?;
    parse_nvidia_smi_csv(&stdout)
}

pub fn probe_hardware() -> HardwareTelemetry {
    let mut sys = System::new_with_specifics(
        RefreshKind::nothing()
            .with_memory(MemoryRefreshKind::everything())
            .with_cpu(CpuRefreshKind::everything()),
    );
    sys.refresh_memory();

    const BYTES_PER_MIB: u64 = 1024 * 1024;
    let ram_total_mb = sys.total_memory() / BYTES_PER_MIB;
    let ram_used_mb = sys.used_memory() / BYTES_PER_MIB;
    let cpu_name = sys
        .cpus()
        .first()
        .map(|cpu| cpu.brand().trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Unknown CPU".to_string());

    let (gpu_name, vram_total_mb, vram_used_mb) = match query_nvidia_smi() {
        Some((name, total_mb, used_mb)) => (Some(name), Some(total_mb), Some(used_mb)),
        None => (None, None, None),
    };

    HardwareTelemetry {
        cpu_name,
        ram_total_mb,
        ram_used_mb,
        gpu_name,
        vram_total_mb,
        vram_used_mb,
    }
}

pub fn parse_nvidia_smi_gpu_list(output: &str) -> Vec<GpuDeviceOption> {
    output
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            // Split index from left and memory from right so commas inside GPU names stay intact.
            let (idx_str, rest) = trimmed.split_once(',')?;
            let (name_str, total_str) = rest.rsplit_once(',')?;
            let idx = idx_str.trim().parse::<u32>().ok()?;
            let name = name_str.trim();
            if name.is_empty() {
                return None;
            }
            let total_mb = total_str.trim().parse::<u64>().ok()?;
            let vram_label = if total_mb >= 1024 {
                format!("{} GB", ((total_mb as f64) / 1024.0).round() as u64)
            } else {
                format!("{total_mb} MB")
            };
            Some(GpuDeviceOption {
                id: format!("gpu:{idx}"),
                label: format!("GPU {idx}: {name} ({vram_label})"),
                vram_total_mb: Some(total_mb),
            })
        })
        .collect()
}

pub fn list_gpu_devices() -> Vec<GpuDeviceOption> {
    let mut devices = vec![GpuDeviceOption {
        id: "auto".to_string(),
        label: "Auto (Best Available)".to_string(),
        vram_total_mb: None,
    }];

    let mut cmd = Command::new("nvidia-smi");
    cmd.args([
        "--query-gpu=index,name,memory.total",
        "--format=csv,noheader,nounits",
    ]);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    if let Ok(output) = cmd.output() {
        if output.status.success() {
            if let Ok(stdout) = String::from_utf8(output.stdout) {
                devices.extend(parse_nvidia_smi_gpu_list(&stdout));
            }
        }
    }

    devices.push(GpuDeviceOption {
        id: "cpu".to_string(),
        label: "CPU Only".to_string(),
        vram_total_mb: None,
    });

    devices
}

#[cfg(test)]
pub mod tests {
    use super::*;

    #[test]
    fn test_parse_nvidia_smi_csv_valid() {
        let csv = "NVIDIA GeForce RTX 4050 Laptop GPU, 6141, 1420\n";
        assert_eq!(
            parse_nvidia_smi_csv(csv),
            Some(("NVIDIA GeForce RTX 4050 Laptop GPU".to_string(), 6141, 1420))
        );
    }

    #[test]
    fn test_parse_nvidia_smi_missing_or_malformed() {
        assert_eq!(parse_nvidia_smi_csv(""), None);
        assert_eq!(parse_nvidia_smi_csv("   \n  "), None);
        assert_eq!(
            parse_nvidia_smi_csv("name, memory.total [MiB], memory.used [MiB]\n"),
            None
        );
        assert_eq!(
            parse_nvidia_smi_csv(
                "NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver."
            ),
            None
        );
        assert_eq!(parse_nvidia_smi_csv("GPU Name, not_a_number, 100"), None);
        assert_eq!(parse_nvidia_smi_csv(", 6141, 1420"), None);
    }

    #[test]
    fn test_compute_vram_fit_tiers() {
        assert_eq!(compute_vram_fit(4800, Some(6141), 16384), FitStatus::FitsVram);
        assert_eq!(
            compute_vram_fit(8500, Some(6141), 16384),
            FitStatus::PartialOffload
        );
        assert_eq!(
            compute_vram_fit(24000, Some(6141), 16384),
            FitStatus::TooLarge
        );
        assert_eq!(
            compute_vram_fit(3000, None, 16384),
            FitStatus::PartialOffload
        );
    }

    #[test]
    fn test_probe_hardware_populates_cpu_and_ram() {
        let telemetry = probe_hardware();
        assert!(!telemetry.cpu_name.is_empty());
        assert!(telemetry.ram_total_mb > 0);
        assert!(telemetry.ram_used_mb <= telemetry.ram_total_mb);
    }

    #[test]
    fn test_parse_nvidia_smi_gpu_list() {
        let csv = "0, NVIDIA GeForce RTX 4050 Laptop GPU, 6141\n1, NVIDIA RTX A4000, 16384\n";
        let gpus = parse_nvidia_smi_gpu_list(csv);
        assert_eq!(gpus.len(), 2);
        assert_eq!(gpus[0].id, "gpu:0");
        assert_eq!(gpus[0].label, "GPU 0: NVIDIA GeForce RTX 4050 Laptop GPU (6 GB)");
        assert_eq!(gpus[0].vram_total_mb, Some(6141));
        assert_eq!(gpus[1].id, "gpu:1");
        assert_eq!(gpus[1].label, "GPU 1: NVIDIA RTX A4000 (16 GB)");
        assert_eq!(gpus[1].vram_total_mb, Some(16384));

        assert!(parse_nvidia_smi_gpu_list("").is_empty());
        assert!(parse_nvidia_smi_gpu_list("index, name, memory.total").is_empty());
    }
}
