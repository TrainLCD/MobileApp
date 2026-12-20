// Generate typed static tables so the first score on a ride never parses the
// two forests or allocates a separate vector for every decision node.
use std::{
    env,
    fs::File,
    io::{BufWriter, Write},
    path::PathBuf,
};

fn main() {
    let path = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("forests.rs");
    let mut out = BufWriter::new(File::create(path).unwrap());
    for (name, file, features) in [
        ("STOP", "stop-forest", 45),
        ("RELEASE", "brake-release-forest", 52),
    ] {
        let source = format!("../../assets/imu/{file}.json");
        println!("cargo:rerun-if-changed={source}");
        let model: serde_json::Value =
            serde_json::from_reader(File::open(source).unwrap()).unwrap();
        let trees = model["trees"].as_array().unwrap();
        assert!(!trees.is_empty());
        writeln!(out, "static {name}: Forest = Forest(&[").unwrap();
        for tree in trees {
            let rows = tree.as_array().unwrap();
            assert!(!rows.is_empty());
            writeln!(out, "&[").unwrap();
            for (index, row) in rows.iter().enumerate() {
                match row.as_array().unwrap().as_slice() {
                    [value] => {
                        let p = value.as_f64().unwrap();
                        assert!((0. ..=1.).contains(&p));
                        writeln!(out, "Node::Leaf(f64::from_bits({})),", p.to_bits()).unwrap();
                    }
                    [feature, threshold, right] => {
                        let feature = feature.as_u64().unwrap();
                        let right = right.as_u64().unwrap() as usize;
                        let split = threshold.as_f64().unwrap().to_bits();
                        assert!(feature < features && right > index && right < rows.len());
                        writeln!(
                            out,
                            "Node::Split({feature}, f64::from_bits({split}), {right}),"
                        )
                        .unwrap();
                    }
                    _ => panic!("invalid {file} node {index}"),
                }
            }
            writeln!(out, "],").unwrap();
        }
        writeln!(out, "]);").unwrap();
    }
}
