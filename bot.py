import re
import time
import io
import requests
import pytesseract
from PIL import Image
import telebot
from telebot import types

# ================= CONFIGURAÇÕES =================
BOT_TOKEN = "8718117505:AAEombrXG5aLWV45dbG7ZqfqhDOpDPb9HTQ"
ADMIN_TELEGRAM_ID = 7714802499
FIREBASE_DB_URL = "https://zrx-destroyer-3b6c7-default-rtdb.firebaseio.com"

PIX_CHAVE_ALEATORIA = "12a00a2d-8fe5-42db-bf95-cadd67117284"
PIX_CHAVE_CELULAR = "91985707111"

PLANS = {
    "p15":  {"price_str": "R$15,00",  "price_val": 15.00,  "days": 20,  "label": "💎 R$15,00 · 20 dias"},
    "p20":  {"price_str": "R$20,00",  "price_val": 20.00,  "days": 30,  "label": "💎 R$20,00 · 30 dias"},
    "p30":  {"price_str": "R$30,00",  "price_val": 30.00,  "days": 35,  "label": "💎 R$30,00 · 35 dias"},
    "p47":  {"price_str": "R$47,00",  "price_val": 47.00,  "days": 60,  "label": "💎 R$47,00 · 2 meses"},
    "p50":  {"price_str": "R$50,99",  "price_val": 50.99,  "days": 120, "label": "💎 R$50,99 · 4 meses"},
    "p80":  {"price_str": "R$80,00",  "price_val": 80.00,  "days": 180, "label": "💎 R$80,00 · 6 meses"},
    "p120": {"price_str": "R$120,00", "price_val": 120.00, "days": 240, "label": "💎 R$120,00 · 8 meses"},
}

DAY_MS = 24 * 60 * 60 * 1000
bot = telebot.TeleBot(BOT_TOKEN, parse_mode="HTML")

user_sessions = {}


def clean_app_id(raw_id: str) -> str:
    clean = str(raw_id or "").strip().lower().lstrip("@")
    return re.sub(r"[^a-z0-9_]", "", clean)


def fb_get_user(app_id_clean: str):
    r = requests.get(f"{FIREBASE_DB_URL}/users/{app_id_clean}.json", timeout=10)
    return r.json() if r.ok else None


def fb_add_days(app_id_clean: str, days: int, plan_label: str):
    existing = fb_get_user(app_id_clean) or {}
    now_ms = int(time.time() * 1000)
    base_ms = max(now_ms, int(existing.get("expiresAt", 0)))
    new_expires = base_ms + (days * DAY_MS)

    payload = {
        "userId": f"@{app_id_clean}",
        "plan": plan_label,
        "trialUsed": True,
        "createdAt": existing.get("createdAt", now_ms),
        "expiresAt": new_expires,
        "updatedAt": now_ms,
    }
    r = requests.put(
        f"{FIREBASE_DB_URL}/users/{app_id_clean}.json",
        json=payload,
        timeout=10,
    )
    return r.ok, payload


def build_plans_keyboard():
    kb = types.InlineKeyboardMarkup(row_width=1)
    for code, info in PLANS.items():
        kb.add(types.InlineKeyboardButton(text=info["label"], callback_data=f"plan:{code}"))
    return kb


def send_pix_instructions(chat_id: int, plan_code: str):
    plan = PLANS[plan_code]
    session = user_sessions.setdefault(chat_id, {})
    session["plan_code"] = plan_code

    app_id = session.get("app_id")
    id_line = (
        f"👤 <b>Seu ID do App:</b> <code>@{app_id}</code>\n"
        if app_id
        else "⚠️ <b>Importante:</b> Envie também o seu <b>@ID do aplicativo</b>!\n"
    )

    texto = (
        f"⛩️ <b>ZERYX ANIME · PAGAMENTO AUTOMÁTICO</b>\n\n"
        f"Você escolheu: <b>{plan['label']}</b>\n"
        f"{id_line}\n"
        f"💳 <b>Chave PIX Aleatória (toque para copiar):</b>\n"
        f"<code>{PIX_CHAVE_ALEATORIA}</code>\n\n"
        f"📱 <b>Chave PIX Celular (toque para copiar):</b>\n"
        f"<code>{PIX_CHAVE_CELULAR}</code>\n\n"
        f"📌 <b>Como ativar automaticamente:</b>\n"
        f"1️⃣ Faça o PIX no valor exato de <b>{plan['price_str']}</b>.\n"
        f"2️⃣ <b>Quando fizer o pagamento, manda o comprovante aqui no chat</b> (foto ou print) junto com seu <b>@ID do app</b>.\n"
        f"3️⃣ O bot vai conferir o comprovante, confirmar seu <b>@ID</b> e liberar seus <b>{plan['days']} dias</b> na hora!"
    )
    bot.send_message(chat_id, texto)


@bot.message_handler(commands=["start"])
def handle_start(message):
    chat_id = message.chat.id
    parts = message.text.split(maxsplit=1)
    session = user_sessions.setdefault(chat_id, {})

    if len(parts) > 1 and "_" in parts[1]:
        arg_plan, arg_id = parts[1].split("_", 1)
        clean_id = clean_app_id(arg_id)
        if clean_id:
            session["app_id"] = clean_id
        if arg_plan in PLANS:
            send_pix_instructions(chat_id, arg_plan)
            return

    boas_vindas = (
        "⛩️ <b>Bem-vindo ao Bot Oficial ZERYX ANIME!</b>\n\n"
        "Aqui você ativa ou renova seu acesso VIP de forma rápida e automática via PIX.\n"
        "👇 <b>Escolha um dos planos abaixo para começar:</b>"
    )
    bot.send_message(chat_id, boas_vindas, reply_markup=build_plans_keyboard())


@bot.callback_query_handler(func=lambda call: call.data.startswith("plan:"))
def handle_plan_click(call):
    plan_code = call.data.split(":", 1)[1]
    if plan_code not in PLANS:
        return
    bot.answer_callback_query(call.id, "Plano selecionado!")
    send_pix_instructions(call.message.chat.id, plan_code)


@bot.message_handler(content_types=["text"])
def handle_text_id(message):
    chat_id = message.chat.id
    text = message.text.strip()
    session = user_sessions.setdefault(chat_id, {})

    match = re.search(r"@([a-zA-Z0-9_]{3,30})", text)
    if match:
        app_id = clean_app_id(match.group(1))
        session["app_id"] = app_id
        user_db = fb_get_user(app_id)
        if not user_db:
            bot.reply_to(
                message,
                f"⚠️ O ID <code>@{app_id}</code> ainda não apareceu no aplicativo.\n"
                f"Abra o app primeiro, cadastre <code>@{app_id}</code> e depois me mande o comprovante!",
            )
            return

        if session.get("pending_receipt"):
            process_receipt_activation(chat_id, session["plan_code"], app_id)
        else:
            bot.reply_to(
                message,
                f"✅ ID <code>@{app_id}</code> vinculado!\n"
                f"Agora escolha seu plano ou envie o comprovante do PIX aqui no chat.",
                reply_markup=build_plans_keyboard() if not session.get("plan_code") else None,
            )
    else:
        bot.send_message(
            chat_id,
            "👇 Escolha um plano abaixo ou envie seu <b>@ID do app</b> + <b>comprovante PIX</b>:",
            reply_markup=build_plans_keyboard(),
        )


def verify_ocr_receipt(image_bytes: bytes, expected_price: float) -> tuple[bool, str]:
    try:
        img = Image.open(io.BytesIO(image_bytes))
        ocr_text = pytesseract.image_to_string(img, lang="por+eng").lower()

        has_pix_word = any(k in ocr_text for k in ["pix", "comprovante", "transferência", "transferencia", "pagamento"])
        has_dest = (
            "12a00a2d" in ocr_text
            or "985707111" in ocr_text
            or "98570-7111" in ocr_text
        )

        price_int = int(expected_price)
        price_br = f"{expected_price:.2f}".replace(".", ",")
        has_price = (price_br in ocr_text) or (f"r$ {price_int}" in ocr_text) or (f"r${price_int}" in ocr_text)

        if has_pix_word and has_price and has_dest:
            return True, "Comprovante validado automaticamente (PIX + Valor + Chave)."
        return False, f"Leitura parcial (PIX={has_pix_word}, Valor={has_price}, Chave={has_dest})."
    except Exception as e:
        return False, f"Falha OCR: {e}"


def process_receipt_activation(chat_id: int, plan_code: str, app_id: str):
    plan = PLANS[plan_code]
    ok, _ = fb_add_days(app_id, plan["days"], plan["label"])
    if ok:
        user_sessions[chat_id]["pending_receipt"] = False
        bot.send_message(
            chat_id,
            f"✅ <b>PAGAMENTO CONFIRMADO!</b>\n\n"
            f"👤 <b>ID do Aplicativo:</b> <code>@{app_id}</code>\n"
            f"💎 <b>Plano Ativado:</b> {plan['label']}\n"
            f"⏳ <b>Liberado:</b> +{plan['days']} dias de acesso VIP!\n\n"
            f"Volte no aplicativo e clique em <b>↻ Já paguei! Verificar liberação</b>.",
        )
    else:
        bot.send_message(chat_id, "❌ Erro ao atualizar o banco de dados. Tente novamente em instantes.")


@bot.message_handler(content_types=["photo"])
def handle_receipt_photo(message):
    chat_id = message.chat.id
    session = user_sessions.setdefault(chat_id, {})

    if message.caption:
        m = re.search(r"@([a-zA-Z0-9_]{3,30})", message.caption)
        if m:
            session["app_id"] = clean_app_id(m.group(1))

    plan_code = session.get("plan_code")
    if not plan_code:
        bot.reply_to(
            message,
            "⚠️ Antes de enviar o comprovante, toque no plano que você pagou:",
            reply_markup=build_plans_keyboard(),
        )
        return

    app_id = session.get("app_id")
    if not app_id:
        session["pending_receipt"] = True
        bot.reply_to(
            message,
            "📩 Recebi seu comprovante! Agora digite aqui no chat o seu <b>@ID do aplicativo</b> (ex: <code>@seu_id</code>) para eu liberar:",
        )
        return

    bot.send_message(chat_id, "🔍 Analisando comprovante PIX...")
    file_info = bot.get_file(message.photo[-1].file_id)
    img_bytes = bot.download_file(file_info.file_path)

    plan = PLANS[plan_code]
    is_valid, reason = verify_ocr_receipt(img_bytes, plan["price_val"])

    if is_valid:
        process_receipt_activation(chat_id, plan_code, app_id)
    else:
        bot.send_message(
            chat_id,
            f"⏳ <b>Comprovante recebido para o ID</b> <code>@{app_id}</code>!\n"
            f"Estamos concluindo a verificação do plano <b>{plan['label']}</b>. Aguarde um instante.",
        )
        if ADMIN_TELEGRAM_ID:
            kb = types.InlineKeyboardMarkup()
            kb.add(
                types.InlineKeyboardButton(
                    text=f"✅ Liberar {plan['days']}d para @{app_id}",
                    callback_data=f"approve:{chat_id}:{plan_code}:{app_id}",
                )
            )
            bot.send_photo(
                ADMIN_TELEGRAM_ID,
                message.photo[-1].file_id,
                caption=(
                    f"🧾 <b>Novo Comprovante PIX</b>\n"
                    f"👤 ID App: <code>@{app_id}</code>\n"
                    f"💎 Plano: {plan['label']}\n"
                    f"ℹ️ Motivo revisão: {reason}"
                ),
                reply_markup=kb,
            )


@bot.callback_query_handler(func=lambda call: call.data.startswith("approve:"))
def handle_admin_approve(call):
    if call.from_user.id != ADMIN_TELEGRAM_ID:
        return
    _, user_chat_id, plan_code, app_id = call.data.split(":", 3)
    bot.answer_callback_query(call.id, "Liberado!")
    process_receipt_activation(int(user_chat_id), plan_code, app_id)
    bot.edit_message_caption(
        caption=f"✅ <b>APROVADO E LIBERADO!</b>\nID: <code>@{app_id}</code> · Plano: {PLANS[plan_code]['label']}",
        chat_id=call.message.chat.id,
        message_id=call.message.message_id,
    )


print("🤖 Bot ZERYX ANIME rodando...")
bot.infinity_polling(skip_pending=True)
