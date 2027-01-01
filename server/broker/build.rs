fn main() {
    let vpx = pkg_config::Config::new()
        .cargo_metadata(false)
        .probe("vpx")
        .expect("Install libvpx and pkg-config");
    cc::Build::new()
        .includes(&vpx.include_paths)
        .file("src/encode.c")
        .compile("kiln_encoder");
    if let Some(a) = vpx
        .link_paths
        .iter()
        .map(|d| d.join("libvpx.a"))
        .find(|a| a.is_file())
    {
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        println!("cargo:rerun-if-changed={}", a.display());
        std::fs::copy(a, out.join("libkiln_vpx.a")).unwrap();
        println!("cargo:rustc-link-lib=static=kiln_vpx");
    } else {
        pkg_config::probe_library("vpx").unwrap();
    }
    println!("cargo:rerun-if-changed=src/encode.c");
}
