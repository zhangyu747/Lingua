// Child process only. No credentials in arguments, environment or diagnostics.
use std::io::{Read,Write};
use windows_sys::Win32::{Foundation::LocalFree,Security::Cryptography::*};
pub fn pipe(seal:bool)->Option<()> {
    let mut bytes=Vec::new();
    std::io::stdin().take(16*1024*1024+1).read_to_end(&mut bytes).ok()?;
    if bytes.is_empty() || bytes.len()>16*1024*1024 {return None;}
    let input=CRYPT_INTEGER_BLOB{cbData:bytes.len() as u32,pbData:bytes.as_mut_ptr()};
    let mut out=CRYPT_INTEGER_BLOB::default();
    let null=std::ptr::null();
    unsafe {
        let ok=if seal {
            CryptProtectData(&input,std::ptr::null(),null,std::ptr::null(),std::ptr::null(),CRYPTPROTECT_UI_FORBIDDEN,&mut out)
        } else {
            CryptUnprotectData(&input,std::ptr::null_mut(),null,std::ptr::null(),std::ptr::null(),CRYPTPROTECT_UI_FORBIDDEN,&mut out)
        };
        if ok==0 || out.pbData.is_null() {return None;}
        let result=std::io::stdout().write_all(std::slice::from_raw_parts(out.pbData,out.cbData as usize));
        LocalFree(out.pbData.cast());
        result.ok()
    }
}
