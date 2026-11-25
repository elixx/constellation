"""D. DST audit: et_offset/local_to_utc vs zoneinfo America/New_York."""
from datetime import date, datetime, time, timedelta, timezone

from vmath.common import ET, chk, et_offset, local_to_utc, note


# ================================================================ D. DST audit
def section_d():
    print("\n=== D. DST / time audit vs zoneinfo ===")
    if ET is None:
        chk("D zoneinfo available", False, "tzdata missing")
        return

    def off_ref(u):
        return (u.replace(tzinfo=timezone.utc).astimezone(ET).utcoffset().total_seconds()) / 3600

    bad, t = [], datetime(2021, 1, 1)
    end = datetime(2026, 11, 7)
    while t <= end:
        if et_offset(t) != off_ref(t):
            bad.append(t.isoformat())
        t += timedelta(hours=1)
    chk("D et_offset == America/New_York (hourly 2021..2026)", not bad, f"{len(bad)} mismatches {bad[:2]}")

    bad = []
    d = date(2021, 12, 1)
    while d <= date(2026, 11, 6):
        lt = datetime.combine(d, time(0))
        ut = local_to_utc(lt)
        if ut + timedelta(hours=et_offset(ut)) != lt:
            bad.append(d.isoformat())
        d += timedelta(days=1)
    chk("D local_to_utc(midnight) roundtrip exact", not bad, f"{len(bad)} mismatches {bad[:2]}")

    # behavior at ambiguous/nonexistent local times (documented, not used by pipeline)
    spring = local_to_utc(datetime(2026, 3, 8, 2, 30))
    fall = local_to_utc(datetime(2026, 11, 1, 1, 30))
    note(f"local_to_utc(nonexistent 2026-03-08 02:30) -> {spring.isoformat()} (maps as if EST); "
         f"ambiguous 2026-11-01 01:30 -> {fall.isoformat()} (picks EDT). Pipeline only converts local "
         f"midnights, which are never ambiguous.")
