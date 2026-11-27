# /// script
# requires-python = ">=3.8"
# dependencies = ["pywinauto==0.6.9; sys_platform == 'win32'"]
# ///

"""通过 pywinauto 查看和操作指定的 Windows 窗口。"""

import argparse
import ctypes
import json
import sys
from itertools import islice
from pathlib import Path


WIN32_MESSAGE_TIMEOUT_MS = 5000


class DesktopError(RuntimeError):
    """表示桌面操作失败或结果无法核对。"""

    def __init__(self, message, *, needs_verification=False):
        super().__init__(message)
        self.needs_verification = needs_verification


def positive_int(value):
    # 兼容窗口列表中的十六进制句柄和常用的十进制进程号。
    number = int(value, 0)
    if number < 1:
        raise argparse.ArgumentTypeError("请输入正整数。")
    return number


def parse_args():
    parser = argparse.ArgumentParser(description="查看和操作 Windows 桌面控件。")
    parser.add_argument("--backend", choices=("uia", "win32"), default="uia")
    commands = parser.add_subparsers(dest="command", required=True)
    windows = commands.add_parser("windows", help="列出可见的顶层窗口")
    windows.add_argument("--pid", type=positive_int, help="仅列出指定进程的窗口")

    window_options = argparse.ArgumentParser(add_help=False)
    window_options.add_argument("--hwnd", required=True, type=positive_int)
    window_options.add_argument("--pid", required=True, type=positive_int)
    inspect = commands.add_parser(
        "inspect", parents=[window_options], help="查看窗口的控件"
    )
    inspect.add_argument("--depth", type=positive_int, default=5)
    inspect.add_argument("--limit", type=positive_int, default=60)

    control_options = argparse.ArgumentParser(add_help=False, parents=[window_options])
    control_options.add_argument("--name", help="控件的精确名称")
    control_options.add_argument("--class-name")
    control_options.add_argument("--control-id", type=int, help="Win32 控件 ID")
    control_options.add_argument("--auto-id", help="UIA 自动化 ID")
    control_options.add_argument("--control-type", help="UIA 控件类型")
    commands.add_parser("read-text", parents=[control_options], help="读取控件文本")
    commands.add_parser(
        "click", parents=[control_options], help="触发按钮或 UIA Invoke"
    )
    fill = commands.add_parser(
        "set-text", parents=[control_options], help="替换并核对编辑框内容"
    )
    fill.add_argument("--text-file", required=True, type=Path, help="UTF-8 文本文件")

    args = parser.parse_args()
    if args.command in {"read-text", "click", "set-text"}:
        # 两种后端的控件标识不同，按所选后端校验定位参数。
        if args.backend == "win32" and (
            args.auto_id is not None or args.control_type is not None
        ):
            parser.error("--auto-id 和 --control-type 用于 UIA。")
        if args.backend == "uia" and args.control_id is not None:
            parser.error("--control-id 用于 Win32。")
        args.criteria = {
            key: getattr(args, key)
            for key in ("class_name", "control_id", "auto_id", "control_type")
            if getattr(args, key) is not None
        }
        if args.name is not None and args.backend == "win32":
            args.criteria["predicate_func"] = lambda element: win32_name_matches(
                element, args.name
            )
        elif args.name is not None:
            args.criteria["predicate_func"] = lambda element: element.name == args.name
        if not args.criteria:
            parser.error("请提供至少一个从控件列表查到的定位条件。")
    return args


def describe_window(hwnd, expected_pid):
    import pywintypes
    import win32con
    import win32gui
    import win32process

    # 只接受可见的顶层窗口，结合进程号核对句柄的归属。
    if not hwnd or not win32gui.IsWindowVisible(hwnd):
        return None
    try:
        if win32gui.GetAncestor(hwnd, win32con.GA_ROOT) != hwnd:
            return None
        pid = win32process.GetWindowThreadProcessId(hwnd)[1]
        if expected_pid is not None and pid != expected_pid:
            return None
        return {
            "hwnd": hex(hwnd),
            "pid": pid,
            "title": win32gui.GetWindowText(hwnd),
            "class_name": win32gui.GetClassName(hwnd),
        }
    except pywintypes.error:
        # 枚举期间窗口可能关闭。若窗口仍在，将异常交给调用方处理。
        if win32gui.IsWindow(hwnd):
            raise
        return None


def require_window(args):
    window = describe_window(args.hwnd, args.pid)
    if window is None:
        raise DesktopError("找不到该进程的可见顶层窗口。请重新列出窗口。")
    return window


def describe_control(control, backend):
    element = control.element_info
    info = {"class_name": element.class_name, "enabled": control.is_enabled()}
    if backend == "uia":
        info.update(
            name=element.name,
            auto_id=element.automation_id,
            control_type=element.control_type,
        )
    else:
        from pywinauto.controls.win32_controls import EditWrapper

        info["control_id"] = element.control_id
        # Win32 编辑框的名称可能是输入内容，枚举时通过类名和控件 ID 定位它。
        if not isinstance(control, EditWrapper):
            info["name"] = element.name
    return info


def is_password_field(control, backend):
    if backend == "uia":
        return control.element_info.element.CurrentIsPassword

    from pywinauto.controls.win32_controls import EditWrapper
    from win32con import ES_PASSWORD

    # ES_PASSWORD 是编辑框的样式位，在其他控件上可能有不同含义。
    return isinstance(control, EditWrapper) and control.has_style(ES_PASSWORD)


def send_win32_message(hwnd, message, wparam=0, lparam=0):
    from pywintypes import error
    from win32api import SetLastError
    from win32con import SMTO_ABORTIFHUNG, SMTO_BLOCK
    from win32gui import SendMessageTimeout
    from winerror import ERROR_TIMEOUT

    # 清除上一次调用的错误码，区分超时和其他 Windows 错误。
    SetLastError(0)
    try:
        _, result = SendMessageTimeout(
            hwnd,
            message,
            wparam,
            lparam,
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            WIN32_MESSAGE_TIMEOUT_MS,
        )
    except error as exc:
        if exc.winerror == ERROR_TIMEOUT:
            raise DesktopError("Win32 控件响应超时。") from exc
        raise DesktopError(
            f"Win32 控件消息未完成（Windows 错误码 {exc.winerror}）。"
        ) from exc
    return result


def read_win32_text(hwnd):
    from win32con import WM_GETTEXT, WM_GETTEXTLENGTH

    # 长度查询和取文本都可能等待目标窗口，两条消息都使用超时。
    size = send_win32_message(hwnd, WM_GETTEXTLENGTH) + 1
    buffer = ctypes.create_unicode_buffer(size)
    send_win32_message(hwnd, WM_GETTEXT, size, ctypes.addressof(buffer))
    return buffer.value


def win32_name_matches(element, name):
    from pywinauto.controls.hwndwrapper import HwndWrapper

    # Win32 会拒绝跨进程读取密码框，搜索其他控件时跳过这类字段。
    control = HwndWrapper(element)
    if is_password_field(control, "win32"):
        return False
    return read_win32_text(control.handle) == name


def read_text(control, backend):
    if is_password_field(control, backend):
        raise DesktopError("密码字段无法回读。")
    if backend == "win32":
        return read_win32_text(control.handle)
    if control.element_info.control_type == "Edit":
        # UIA 编辑框通过 Value 模式读取输入值。
        return control.get_value()
    return control.window_text()


def prepare_win32_text(control, text):
    from pywinauto.controls.win32_controls import EditWrapper
    from win32con import EM_GETLIMITTEXT, ES_READONLY

    if not isinstance(control, EditWrapper) or control.has_style(ES_READONLY):
        raise DesktopError("请选择可写的 Win32 编辑框。")

    payload = text.replace("\n", "\r\n")
    # 按编辑框的编码计算长度。Unicode 编辑框中的表情符号可能占两个 UTF-16 单元。
    if ctypes.windll.user32.IsWindowUnicode(ctypes.c_void_p(control.handle)):
        length = len(payload.encode("utf-16-le")) // 2
    else:
        try:
            length = len(payload.encode("mbcs"))
        except UnicodeEncodeError as exc:
            raise DesktopError("当前 Win32 编辑框的编码无法表示输入中的字符。") from exc

    limit = send_win32_message(control.handle, EM_GETLIMITTEXT)
    if 0 < limit < length:
        raise DesktopError(f"输入长度 {length} 超过控件上限 {limit}，已取消写入。")
    return payload


def set_text(control, backend, text):
    if "\x00" in text:
        raise DesktopError("文本包含 Windows 编辑框无法写入的空字符。")
    if is_password_field(control, backend):
        raise DesktopError("此字段无法回读以核对填写结果。")

    if backend == "uia":
        if (
            control.element_info.control_type != "Edit"
            or control.iface_value.CurrentIsReadOnly
        ):
            raise DesktopError("请选择可写的 UIA 编辑框。")
    else:
        from win32con import EM_REPLACESEL, EM_SETSEL

        payload = prepare_win32_text(control, text)
        send_win32_message(control.handle, EM_SETSEL, 0, -1)

    # 写入请求发出后，超时或回读失败时字段可能已经改变。
    try:
        if backend == "uia":
            control.iface_value.SetValue(text)
        else:
            send_win32_message(control.handle, EM_REPLACESEL, True, payload)
        actual = read_text(control, backend)
    except Exception as exc:
        reason = str(exc) or type(exc).__name__
        raise DesktopError(
            f"{reason} 写入结果待核对，请先重新读取字段。", needs_verification=True
        ) from exc

    # 统一回读值的换行符，再核对控件实际接受的文本。
    if actual is None or actual.replace("\r\n", "\n").replace("\r", "\n") != text:
        raise DesktopError(
            "写入后回读内容与原文不符，字段可能已改变。请先重新读取字段。",
            needs_verification=True,
        )


def click(control, backend):
    if backend == "uia":
        control.invoke()
    else:
        from pywinauto.controls.win32_controls import ButtonWrapper

        if not isinstance(control, ButtonWrapper):
            raise DesktopError("请选择 Win32 按钮。")
        control.click()


def run(args):
    if sys.platform != "win32":
        raise DesktopError("此工具需要 Windows 桌面会话。")
    try:
        from pywinauto import Desktop
    except ImportError as exc:
        raise DesktopError(
            "无法加载 pywinauto。请用 uv run --script 运行此脚本，并检查依赖安装结果。"
        ) from exc

    # 关闭 pywinauto 的模糊属性查找，按显式条件定位控件。
    desktop = Desktop(backend=args.backend, allow_magic_lookup=False)
    if args.command == "windows":
        windows = (
            describe_window(window.handle, args.pid)
            for window in desktop.windows(visible_only=True)
        )
        return {"windows": [window for window in windows if window is not None]}

    # 先读完输入文件，再定位控件，缩短定位和写入之间的间隔。
    text = (
        args.text_file.read_text(encoding="utf-8-sig")
        if args.command == "set-text"
        else None
    )
    window_info = require_window(args)
    scope = desktop.window(handle=args.hwnd)
    window = scope.wrapper_object()
    if args.command == "inspect":
        visible = (
            item for item in window.descendants(depth=args.depth) if item.is_visible()
        )
        # 多取一个可见控件，用来判断结果是否超过输出数量上限。
        controls = list(islice(visible, args.limit + 1))
        return {
            "window": window_info,
            "controls": [
                describe_control(item, args.backend) for item in controls[: args.limit]
            ],
            "truncated": len(controls) > args.limit,
        }

    # 在指定窗口内解析唯一匹配的控件，再核对窗口句柄和进程号。
    control = scope.child_window(**args.criteria).wrapper_object()
    require_window(args)
    if args.command == "read-text":
        return {"text": read_text(control, args.backend)}

    window.verify_actionable()
    control.verify_actionable()
    if args.command == "set-text":
        set_text(control, args.backend, text)
        return {"action": "set-text", "verified": True}

    # 调用结束后由上层流程回读业务结果，例如保存状态。
    click(control, args.backend)
    return {"action": "click"}


def main():
    args = parse_args()
    try:
        result = run(args)
    except Exception as exc:
        failure = {"ok": False, "error": str(exc), "error_type": type(exc).__name__}
        if isinstance(exc, DesktopError) and exc.needs_verification:
            failure["needs_verification"] = True
        print(json.dumps(failure, ensure_ascii=False))
        return 1
    print(json.dumps({"ok": True, **result}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    # Windows 重定向输出时也使用 UTF-8，保留 JSON 和命令帮助中的中文。
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    sys.exit(main())
