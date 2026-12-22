import Link from "next/link";
import { db } from "@/lib/dashboard/db";
import { Card, PageHeader } from "@/components/dashboard/ui";
import { AutomationForm, QuickRepliesManager } from "@/components/whatsapp/AutomationForm";
import { withDefaults, type AutomationSettings } from "@/lib/whatsapp/automation-shared";
import { addQuickReply, deleteQuickReply, saveBookingBotSettings, saveWhatsAppAutomation, setWhatsAppCron } from "@/lib/dashboard/actions/whatsapp";
import { CronSwitch } from "@/components/whatsapp/CronSwitch";
import { kbTopics } from "@/lib/whatsapp/booking-bot/runner";
import { BookingBotCard, type BookingBotSettings } from "@/components/whatsapp/BookingBotCard";

export const dynamic = "force-dynamic";
export const metadata = { title: "WhatsApp automation" };

export default async function WhatsAppAutomationPage({ searchParams }: { searchParams: Promise<{ account?: string }> }) {
  const { account } = await searchParams;
  const withBot = await db.from("wa_accounts").select("id, label, display_phone, automation, booking_bot, project_id, client_projects(name)").order("created_at");
  // Until the booking-bot SQL has been run there is no booking_bot column: the page then works as before, without the bot card.
  const botReady = !withBot.error;
  const rows = botReady ? withBot.data : (await db.from("wa_accounts").select("id, label, display_phone, automation, client_projects(name)").order("created_at")).data;
  const accounts = (rows ?? []) as unknown as {
    id: string;
    label: string | null;
    display_phone: string | null;
    automation: Partial<AutomationSettings> | null;
    booking_bot: Partial<BookingBotSettings> | null;
    project_id?: string | null;
    client_projects: { name: string } | null;
  }[];
  const selected = accounts.find((a) => a.id === account) ?? accounts[0];
  const { data: quick } = selected
    ? await db.from("wa_quick_replies").select("id, title, body").eq("account_id", selected.id).order("sort_order")
    : { data: [] };
  const botTopics = selected?.project_id ? await kbTopics(selected.project_id, { draft: selected.booking_bot?.audience !== "all" }) : [];
  // null = the switch SQL has not been run yet (or the job is missing).
  const cron = await db.rpc("wa_auto_cron_status");
  const cronOn = cron.error || cron.data === null ? null : cron.data === true;
  const name = (a: (typeof accounts)[number]) => a.client_projects?.name ?? a.label ?? a.display_phone ?? "WhatsApp";
  const initial: AutomationSettings = withDefaults(selected?.automation);

  async function save(s: AutomationSettings) {
    "use server";
    return saveWhatsAppAutomation(selected!.id, s);
  }
  async function saveBot(s: BookingBotSettings) {
    "use server";
    return saveBookingBotSettings(selected!.id, s);
  }
  async function add(title: string, body: string) {
    "use server";
    return addQuickReply(selected!.id, title, body);
  }

  return (
    <>
      <PageHeader title="WhatsApp automation" description="Automatic replies per number. Everything is off until you write the message and switch it on." />
      <CronSwitch initial={cronOn} onSet={setWhatsAppCron} />
      {!selected ? (
        <Card className="p-6">
          <p className="text-small text-ink-muted">No WhatsApp number connected yet.</p>
        </Card>
      ) : (
        <>
          {accounts.length > 1 && (
            <nav className="flex flex-wrap gap-2 mb-4 text-small">
              {accounts.map((a) => (
                <Link
                  key={a.id}
                  href={`/dashboard/whatsapp/automation?account=${a.id}`}
                  className={`rounded-lg border px-3 py-1.5 ${a.id === selected.id ? "border-ink bg-ink text-cloud" : "border-ink/15 hover:bg-ink/5"}`}
                >
                  {name(a)}
                </Link>
              ))}
            </nav>
          )}
          <div className="grid gap-6 lg:grid-cols-[1fr_380px] items-start">
            <AutomationForm key={selected.id} initial={initial} onSave={save} />
            <QuickRepliesManager items={quick ?? []} onAdd={add} onDelete={deleteQuickReply} />
          </div>
          {botReady && (
          <BookingBotCard
            key={`bot-${selected.id}`}
            initial={{
              enabled: selected.booking_bot?.enabled === true,
              hotelName: selected.booking_bot?.hotelName ?? "",
              // A number set up before this choice existed keeps booking by itself; a new one starts with staff booking.
              bookingMode: selected.booking_bot?.bookingMode ?? (selected.booking_bot ? "bot" : "staff"),
              alertEmail: selected.booking_bot?.alertEmail ?? "",
              // A bot that books by itself was set up before tests existed and answers everyone; staff mode starts as a test.
              audience: selected.booking_bot?.audience ?? (selected.booking_bot && selected.booking_bot.bookingMode !== "staff" ? "all" : "test"),
              testNumbers: selected.booking_bot?.testNumbers ?? "",
              advanceMode: selected.booking_bot?.advanceMode === "first_night" ? "first_night" : selected.booking_bot?.advanceMode === "none" ? "none" : "percent",
              advanceValue: selected.booking_bot?.advanceValue ?? 30,
              holdMinutes: selected.booking_bot?.holdMinutes ?? 120,
              paymentText: selected.booking_bot?.paymentText ?? "",
              refundNote: selected.booking_bot?.refundNote ?? "",
              info: Array.isArray(selected.booking_bot?.info) ? selected.booking_bot!.info! : [],
            }}
            kbTopics={botTopics}
            onSave={saveBot}
          />
          )}
        </>
      )}
    </>
  );
}
