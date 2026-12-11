"""SMTP password kept in Windows Credential Manager, so scheduled runs can send email.

Credential Manager encrypts the secret with the signed-in Windows account (DPAPI): it is not in any
project file, and other accounts on the PC cannot read it. You can view or delete the entry in
Control Panel > Credential Manager > Windows Credentials > "VFEX InfraCo SMTP".
On other platforms these functions do nothing and VFEX_SMTP_PASSWORD remains the way in.
"""
from __future__ import annotations

import ctypes
import sys

TARGET = "VFEX InfraCo SMTP"
_CRED_TYPE_GENERIC = 1
_CRED_PERSIST_LOCAL_MACHINE = 2
_ERROR_NOT_FOUND = 1168

if sys.platform == "win32":
    from ctypes import wintypes

    class _CREDENTIAL(ctypes.Structure):
        _fields_ = [
            ("Flags", wintypes.DWORD), ("Type", wintypes.DWORD), ("TargetName", wintypes.LPWSTR),
            ("Comment", wintypes.LPWSTR), ("LastWritten", wintypes.FILETIME),
            ("CredentialBlobSize", wintypes.DWORD), ("CredentialBlob", ctypes.POINTER(ctypes.c_ubyte)),
            ("Persist", wintypes.DWORD), ("AttributeCount", wintypes.DWORD), ("Attributes", ctypes.c_void_p),
            ("TargetAlias", wintypes.LPWSTR), ("UserName", wintypes.LPWSTR),
        ]

    _advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    _advapi.CredWriteW.argtypes = [ctypes.POINTER(_CREDENTIAL), wintypes.DWORD]
    _advapi.CredWriteW.restype = wintypes.BOOL
    _advapi.CredReadW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                  ctypes.POINTER(ctypes.POINTER(_CREDENTIAL))]
    _advapi.CredReadW.restype = wintypes.BOOL
    _advapi.CredDeleteW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD]
    _advapi.CredDeleteW.restype = wintypes.BOOL
    _advapi.CredFree.argtypes = [ctypes.c_void_p]


def available() -> bool:
    return sys.platform == "win32"


def save_password(username: str, password: str) -> None:
    if not available():
        raise RuntimeError("Saving the password needs Windows; set VFEX_SMTP_PASSWORD instead")
    blob = password.encode("utf-16-le")
    buf = (ctypes.c_ubyte * len(blob)).from_buffer_copy(blob)
    cred = _CREDENTIAL(Type=_CRED_TYPE_GENERIC, TargetName=TARGET, CredentialBlobSize=len(blob),
                       CredentialBlob=ctypes.cast(buf, ctypes.POINTER(ctypes.c_ubyte)),
                       Persist=_CRED_PERSIST_LOCAL_MACHINE, UserName=username or "",
                       Comment="SMTP login for the InfraCo VFEX share price email")
    if not _advapi.CredWriteW(ctypes.byref(cred), 0):
        raise ctypes.WinError(ctypes.get_last_error())


def _read() -> tuple[str, str] | None:
    if not available():
        return None
    pcred = ctypes.POINTER(_CREDENTIAL)()
    if not _advapi.CredReadW(TARGET, _CRED_TYPE_GENERIC, 0, ctypes.byref(pcred)):
        err = ctypes.get_last_error()
        if err == _ERROR_NOT_FOUND:
            return None
        raise ctypes.WinError(err)
    try:
        c = pcred.contents
        secret = ctypes.string_at(c.CredentialBlob, c.CredentialBlobSize).decode("utf-16-le")
        return (c.UserName or ""), secret
    finally:
        _advapi.CredFree(pcred)


def get_password(username: str = "") -> str | None:
    """The saved password, if it was saved for this username (or for no particular username)."""
    try:
        found = _read()
    except OSError:
        return None
    if not found:
        return None
    saved_user, secret = found
    if username and saved_user and saved_user.lower() != username.lower():
        return None
    return secret


def saved_username() -> str | None:
    """Which login a password is saved for (None = nothing saved). Never returns the secret."""
    try:
        found = _read()
    except OSError:
        return None
    return found[0] if found else None


def delete_password() -> bool:
    if not available():
        return False
    if _advapi.CredDeleteW(TARGET, _CRED_TYPE_GENERIC, 0):
        return True
    if ctypes.get_last_error() == _ERROR_NOT_FOUND:
        return False
    raise ctypes.WinError(ctypes.get_last_error())
