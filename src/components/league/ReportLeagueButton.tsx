import { useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { DropdownSelect } from '@/components/ui/dropdown-select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { publicPlayApi, type ReportReason } from '@/lib/publicPlayApi';

const LEAGUE_REPORT_REASONS: { value: ReportReason; label: string }[] = [
  { value: 'abusive_name', label: 'The league name' },
  { value: 'other', label: 'Something else' },
];

interface ReportLeagueButtonProps {
  leagueName: string;
  /** The league's admin: reports about a league are filed against them (the existing reports page shows it). */
  adminId: string;
}

/**
 * The "..." menu on a public league page: report the league (its name, or how it is run). It lands on the same
 * admin reports page as player reports, against the league's admin, with the league's name in the details.
 */
export function ReportLeagueButton({ leagueName, adminId }: ReportLeagueButtonProps) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason>('other');
  const [details, setDetails] = useState('');
  const [sending, setSending] = useState(false);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      // The reports page keeps at most 500 characters of details.
      const note = `League "${leagueName}"${details.trim() ? `: ${details.trim()}` : ''}`.slice(0, 500);
      await publicPlayApi.reportPlayer(adminId, null, reason, note);
      toast({ title: 'Report sent', description: 'Thank you. We review every report.' });
      setOpen(false);
      setDetails('');
    } catch (err) {
      toast({ title: "Couldn't send the report", description: err instanceof Error ? err.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="League actions"
            className="h-10 w-10 rounded-full text-[#BDC3C2] hover:bg-white/10 hover:text-white"
          >
            <MoreHorizontal size={18} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="border-[#49474B] bg-[#1D1D1F] font-brockmann text-white">
          <DropdownMenuItem onSelect={() => setOpen(true)}>Report this league</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="border-[#49474B] bg-[#0E0E0F] text-white sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="font-brockmann">Report this league</DialogTitle>
            <DialogDescription className="font-brockmann text-sm text-[#BDC3C2]">
              Tell us what is wrong. Reports are private: the admin won&apos;t know it was you.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={send} className="flex flex-col gap-3">
            <label htmlFor="report-league-reason" className="font-brockmann text-sm font-medium">Reason</label>
            <DropdownSelect
              id="report-league-reason"
              value={reason}
              onChange={(v) => setReason(v as ReportReason)}
              options={LEAGUE_REPORT_REASONS}
            />
            <label htmlFor="report-league-details" className="font-brockmann text-sm font-medium">
              Details <span className="text-xs text-[#BDC3C2]">(optional)</span>
            </label>
            <Textarea
              id="report-league-details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={420}
              rows={4}
              className="border-[#49474B] bg-[#1D1D1F] font-brockmann text-white"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)} className="border-[#49474B] bg-transparent text-white">
                Cancel
              </Button>
              <Button type="submit" disabled={sending} className="bg-[#680AFF] text-white hover:bg-[#794DFF]">
                {sending ? 'Sending…' : 'Send report'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
