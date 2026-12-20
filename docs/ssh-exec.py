#!/usr/bin/env python3
"""SSH 执行/上传辅助脚本（仅用于本次部署，不包含任何凭据）。

凭据通过环境变量传入：
  SSH_HOST, SSH_PORT, SSH_USER, SSH_PASS
用法：
  python docs/ssh-exec.py "uname -a"
  python docs/ssh-exec.py --put local.txt /tmp/remote.txt
  python docs/ssh-exec.py --get /etc/os-release docs/os-release.txt
"""
import os
import sys
import paramiko


def _configure_stdio() -> None:
    # Windows 控制台默认 GBK 时，远端输出中的 Unicode（如 ✓）会触发
    # UnicodeEncodeError；改为 UTF-8 + replace，避免本地误报但不丢失主体输出。
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            # 不影响主流程（上传/执行/退出码透传）
            pass


def connect():
    host = os.environ.get("SSH_HOST")
    port = int(os.environ.get("SSH_PORT", "22"))
    user = os.environ.get("SSH_USER", "root")
    password = os.environ.get("SSH_PASS")
    if not host or not password:
        raise SystemExit("SSH_HOST / SSH_PASS 未设置")
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(host, port=port, username=user, password=password,
                   timeout=20, banner_timeout=20, auth_timeout=20,
                   look_for_keys=False, allow_agent=False)
    return client


def main():
    _configure_stdio()
    args = sys.argv[1:]
    client = connect()
    try:
        if args and args[0] == "--put":
            local, remote = args[1], args[2]
            sftp = client.open_sftp()
            sftp.put(local, remote)
            sftp.close()
            print("PUT_OK", local, "->", remote)
            return 0
        if args and args[0] == "--get":
            remote, local = args[1], args[2]
            sftp = client.open_sftp()
            sftp.get(remote, local)
            sftp.close()
            print("GET_OK", remote, "->", local)
            return 0
        if args and args[0] == "--script":
            local, remote = args[1], args[2]
            sftp = client.open_sftp()
            sftp.put(local, remote)
            sftp.close()
            command = f"bash {remote}"
        else:
            command = " ".join(args) if args else sys.stdin.read()
        stdin, stdout, stderr = client.exec_command(command, timeout=120)
        out = stdout.read().decode("utf-8", "replace")
        err = stderr.read().decode("utf-8", "replace")
        code = stdout.channel.recv_exit_status()
        sys.stdout.write(out)
        if err:
            sys.stderr.write(err)
        print(f"\n[exit={code}]")
        return code
    finally:
        client.close()


if __name__ == "__main__":
    sys.exit(main())
