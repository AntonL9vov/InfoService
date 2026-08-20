from aiogram.fsm.state import State, StatesGroup


class Onboarding(StatesGroup):
    timezone = State()
