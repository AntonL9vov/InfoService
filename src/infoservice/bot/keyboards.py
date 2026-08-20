from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo
from pydantic import AnyHttpUrl


MAIN_MENU_CALLBACKS = ("reports", "settings", "help")


def _mini_app_button(text: str, mini_app_url: str, *, report_id: str | None = None) -> InlineKeyboardButton:
    url = str(AnyHttpUrl(mini_app_url))
    if report_id:
        separator = "&" if "?" in url else "?"
        url = f"{url}{separator}report={report_id}"
    return InlineKeyboardButton(text=text, web_app=WebAppInfo(url=url))


def main_menu(mini_app_url: str | None) -> InlineKeyboardMarkup:
    rows = [[InlineKeyboardButton(text="📰 Мои отчёты", callback_data="reports")]]
    if mini_app_url:
        rows.append([_mini_app_button("⚙️ Открыть настройки", mini_app_url)])
    rows.append([
        InlineKeyboardButton(text="🌍 Часовой пояс", callback_data="settings"),
        InlineKeyboardButton(text="❓ Помощь", callback_data="help"),
    ])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def settings_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="🌍 Часовой пояс", callback_data="settings:timezone")],
        [InlineKeyboardButton(text="‹ Главное меню", callback_data="menu")],
    ])


def back_to_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text="‹ Главное меню", callback_data="menu")],
    ])


def timezone_menu() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text=zone, callback_data=f"timezone:{zone}")]
        for zone in ("UTC", "Europe/Moscow", "Europe/Berlin")
    ])


def report_menu(report_id: str, mini_app_url: str | None) -> InlineKeyboardMarkup:
    rows = [
        [
            InlineKeyboardButton(text="▶️ Запустить", callback_data=f"report:run:{report_id}"),
            InlineKeyboardButton(text="❔ Почему так?", callback_data=f"report:scores:{report_id}"),
        ],
        [InlineKeyboardButton(text="🕓 История", callback_data=f"report:history:{report_id}")],
    ]
    if mini_app_url:
        rows.append([_mini_app_button("⚙️ Настройки отчёта", mini_app_url, report_id=report_id)])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def report_list_menu(reports, mini_app_url: str | None) -> InlineKeyboardMarkup:
    rows = [
        [InlineKeyboardButton(text=report.name, callback_data=f"report:view:{report.id}")]
        for report in reports
    ]
    if mini_app_url:
        rows.append([_mini_app_button("➕ Создать отчёт", mini_app_url)])
    return InlineKeyboardMarkup(inline_keyboard=rows)
