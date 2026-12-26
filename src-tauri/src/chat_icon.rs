use crate::computer::ComputerAction;

pub fn aliases(name: &str) -> String {
    for group in [
        "plus|tambah|add|new",
        "close|tutup|silang|cross",
        "search|cari|pencarian",
        "check|centang|done",
        "back|kembali|left",
        "next|lanjut|right",
        "play|putar",
        "home|beranda",
        "save|simpan",
        "settings|pengaturan",
        "menu",
        "refresh|muat ulang",
    ] {
        if group.split('|').any(|n| n.eq_ignore_ascii_case(name)) {
            return group.into();
        }
    }
    name.to_lowercase()
}
type Pt = (i32, i32);
fn shape(name: &str) -> Vec<Pt> {
    let mut v = vec![];
    let mut line = |a: Pt, b: Pt| {
        for i in 0..=24 {
            v.push((
                (a.0 * (24 - i) + b.0 * i) / 24,
                (a.1 * (24 - i) + b.1 * i) / 24,
            ));
        }
    };
    match name {
        "plus" => {
            line((12, 0), (12, 24));
            line((0, 12), (24, 12))
        }
        "close" => {
            line((0, 0), (24, 24));
            line((0, 24), (24, 0))
        }
        "check" => {
            line((0, 13), (8, 24));
            line((8, 24), (24, 0))
        }
        "search" => {
            line((16, 16), (24, 24));
            for i in 0..64 {
                let f = i as f32 * std::f32::consts::TAU / 64.;
                v.push((
                    (9. + 9. * f.cos()).round() as i32,
                    (9. + 9. * f.sin()).round() as i32,
                ));
            }
        }
        "play" => {
            line((0, 0), (0, 24));
            line((0, 0), (24, 12));
            line((0, 24), (24, 12))
        }
        "back" | "next" => {
            let x = if name == "back" { 0 } else { 24 };
            line((x, 12), (24 - x, 12));
            line((x, 12), (12, 0));
            line((x, 12), (12, 24))
        }
        _ => {}
    }
    v
}
fn fits(src: &[Pt], dst: &[Pt]) -> bool {
    src.iter()
        .filter(|&&(x, y)| {
            dst.iter()
                .any(|&(a, b)| (a - x).pow(2) + (b - y).pow(2) <= 10)
        })
        .count()
        * 100
        >= src.len() * 92
}
fn scan(data: &[u8], w: usize, h: usize, name: &str) -> Vec<Pt> {
    let template = shape(name);
    if template.is_empty() || w < 16 || h < 16 {
        return vec![];
    }
    let mut result = vec![];
    let gray: Vec<i32> = data
        .chunks_exact(4)
        .map(|p| (p[0] as i32 * 3 + p[1] as i32 * 6 + p[2] as i32) / 10)
        .collect();
    // Trace light and dark boundaries separately so both themes work.
    for sign in [-1, 1] {
        let mut edges = vec![false; w * h];
        for row in 1..h - 1 {
            for p in row * w + 1..(row + 1) * w - 1 {
                edges[p] = [p - 1, p + 1, p - w, p + w]
                    .iter()
                    .any(|&q| (gray[p] - gray[q]) * sign > 45);
            }
        }
        for start in w..edges.len() - w {
            if !edges[start] {
                continue;
            }
            let mut stack = vec![start];
            edges[start] = false;
            let mut points = vec![];
            let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
            while let Some(i) = stack.pop() {
                let (x, y) = (i % w, i / w);
                l = l.min(x);
                t = t.min(y);
                r = r.max(x);
                b = b.max(y);
                if points.len() < 2048 {
                    points.push((x, y))
                }
                for j in [
                    i - 1,
                    i + 1,
                    i - w,
                    i + w,
                    i - w - 1,
                    i - w + 1,
                    i + w - 1,
                    i + w + 1,
                ] {
                    if edges[j] {
                        edges[j] = false;
                        stack.push(j)
                    }
                }
            }
            let (dx, dy) = (r - l, b - t);
            if !(13..=112).contains(&dx)
                || !(12..=112).contains(&dy)
                || dx * 10 > dy * 17
                || dy * 10 > dx * 15
            {
                continue;
            }
            let pts: Vec<_> = points
                .iter()
                .map(|&(x, y)| {
                    (
                        (((x - l) * 24 + dx / 2) / dx) as i32,
                        (((y - t) * 24 + dy / 2) / dy) as i32,
                    )
                })
                .collect();
            if fits(&pts, &template) && fits(&template, &pts) {
                let p = (((l + r) / 2) as i32, ((t + b) / 2) as i32);
                if !result
                    .iter()
                    .any(|&(x, y): &Pt| (x - p.0).abs() < 5 && (y - p.1).abs() < 5)
                {
                    result.push(p)
                }
                if result.len() > 1 {
                    return result;
                }
            }
        }
    }
    result
}
#[derive(serde::Deserialize)]
struct Button {
    x: i32,
    y: i32,
}
pub fn locate(buf: &[u8], w: i32, h: i32, aliases: &str) -> Result<ComputerAction, String> {
    if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) {
        return Err("Ukuran jendela tidak valid.".into());
    }
    let found = if buf.len() == w as usize * h as usize * 4 {
        scan(
            buf,
            w as usize,
            h as usize,
            aliases.split('|').next().unwrap_or(""),
        )
    } else {
        serde_json::from_slice::<Vec<Button>>(buf)
            .map_err(|_| "Tidak bisa membaca ikon")?
            .into_iter()
            .map(|b| (b.x, b.y))
            .collect()
    };
    match found.as_slice() {
        [(x, y)] if (0..w).contains(x) && (0..h).contains(y) => Ok(ComputerAction::Click {
            x: *x,
            y: *y,
            button: "left".into(),
        }),
        [] => Err("Ikon tidak dikenali. Klik dibatalkan.".into()),
        _ => Err("Target ikon tidak unik atau di luar jendela. Klik dibatalkan.".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_light_and_dark_controls_at_multiple_scales() {
        for name in ["plus", "close", "search", "check", "back", "next", "play"] {
            for bg in [0u8, 255] {
                for scale in [1, 2] {
                    let mut img = vec![bg; 90 * 90 * 4];
                    for (x, y) in shape(name) {
                        for i in 0..scale {
                            for j in 0..scale {
                                let pos =
                                    ((15 + y * scale + i) * 90 + 15 + x * scale + j) as usize * 4;
                                img[pos..pos + 3].fill(255 - bg);
                            }
                        }
                    }
                    let found = scan(&img, 90, 90, name);
                    assert_eq!(found.len(), 1, "{name}, scale {scale}, bg {bg}");
                    let center = 15 + 12 * scale;
                    assert!((found[0].0 - center).abs() <= 1 && (found[0].1 - center).abs() <= 1);
                }
            }
        }
    }
    #[test]
    fn duplicate() {
        let mut img = vec![255; 100 * 60 * 4];
        for x in [25, 75] {
            for i in 0..25 {
                for p in [(x + i - 12, 30), (x, 18 + i)] {
                    let k = (p.1 * 100 + p.0) * 4;
                    img[k..k + 3].fill(0)
                }
            }
        }
        assert_eq!(scan(&img, 100, 60, "plus").len(), 2);
        assert!(locate(&img, 100, 60, "plus").is_err());
        assert!(scan(&img, 100, 60, "close").is_empty());
    }
}
