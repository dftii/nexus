import { formatNumber } from "@/lib/format";
import { levelForXp, type LeaderboardPeriod } from "@/lib/engagement";
import type { LeaderboardRow } from "@/server/engagement";

const PERIOD_LABEL: Record<LeaderboardPeriod, string> = {
  lifetime: "all time",
  "7d": "the last 7 days",
  "30d": "the last 30 days",
};

/** Level progress bar; the text beside it carries the same numbers. */
function Progress({ name, totalXp }: { name: string; totalXp: number }) {
  const lvl = levelForXp(totalXp);
  return (
    <div className="flex min-w-40 items-center gap-2">
      <div
        role="progressbar"
        aria-label={`${name}: progress to level ${lvl.level + 1}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={lvl.progressPercent}
        aria-valuetext={`${formatNumber(lvl.xpIntoLevel)} of ${formatNumber(lvl.nextLevelXp - lvl.currentLevelXp)} XP`}
        className="h-2 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full bg-primary"
          style={{ width: `${lvl.progressPercent}%` }}
        />
      </div>
      <span className="text-xs whitespace-nowrap text-muted-foreground">
        {formatNumber(lvl.xpRemaining)} to go
      </span>
    </div>
  );
}

/** One ranking page: rank, member, level, XP and progress to the next level. */
export function LeaderboardTable({
  rows,
  period,
}: {
  rows: readonly LeaderboardRow[];
  period: LeaderboardPeriod;
}) {
  const windowed = period !== "lifetime";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">
          Members ranked by XP earned {PERIOD_LABEL[period]}
        </caption>
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th scope="col" className="py-2 pr-4 font-medium">
              Rank
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Member
            </th>
            <th scope="col" className="px-4 py-2 text-right font-medium">
              Level
            </th>
            {windowed ? (
              <th scope="col" className="px-4 py-2 text-right font-medium">
                XP in period
              </th>
            ) : null}
            <th scope="col" className="px-4 py-2 text-right font-medium">
              Total XP
            </th>
            <th scope="col" className="py-2 pl-4 font-medium">
              Next level
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r) => (
            <tr key={r.discordId}>
              <td className="py-2 pr-4 tabular-nums">{r.rank}</td>
              <th
                scope="row"
                className="max-w-56 truncate px-4 py-2 text-left font-medium"
                title={r.username}
              >
                {r.username}
              </th>
              <td className="px-4 py-2 text-right tabular-nums">
                {levelForXp(r.totalXp).level}
              </td>
              {windowed ? (
                <td className="px-4 py-2 text-right tabular-nums">
                  {formatNumber(r.periodXp ?? 0)}
                </td>
              ) : null}
              <td className="px-4 py-2 text-right tabular-nums">
                {formatNumber(r.totalXp)}
              </td>
              <td className="py-2 pl-4">
                <Progress name={r.username} totalXp={r.totalXp} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
