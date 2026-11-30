import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { LobbyButton } from '@/components/draft-board/LobbyHero';
import { useToast } from '@/hooks/use-toast';
import { publicPlayApi } from '@/lib/publicPlayApi';

/** How long a bot's turn can run before we say it is taking longer than usual. A normal bot pick takes seconds. */
const SLOW_BOT_SECONDS = 45;

/** Seconds since `key` last changed (a new turn), refreshed every few seconds. */
function useSecondsOnThisTurn(key: string): number {
  const [since, setSince] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setSince(Date.now());
    setNow(Date.now());
  }, [key]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, Math.floor((now - since) / 1000));
}

interface LeaveStartedDraftButtonProps {
  draftId: string;
  /** It is a bot's turn right now. */
  botTurn: boolean;
  /** Changes whenever the turn moves on (the pick number), so a long wait on ONE turn can be spotted. */
  turnKey: string;
}

/**
 * "Leave draft" for a public draft that has already started. A started draft used to have no way out, which trapped
 * a player behind a bot that had stopped (and Quick Play sent them straight back). Leaving asks first, then the
 * player's seat is played for them and they go back to the Play page, free to start another game.
 */
export function LeaveStartedDraftButton({ draftId, botTurn, turnKey }: LeaveStartedDraftButtonProps) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const seconds = useSecondsOnThisTurn(turnKey);
  const slow = botTurn && seconds >= SLOW_BOT_SECONDS;

  const leave = async () => {
    setBusy(true);
    try {
      await publicPlayApi.leaveStartedDraft(draftId);
      toast({ title: 'You left the draft', description: 'You can start or join a new game any time.' });
      navigate('/play');
    } catch (err) {
      toast({
        title: "Couldn't leave the draft",
        description: err instanceof Error ? err.message : 'Please try again.',
        variant: 'destructive',
      });
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mt-3 flex flex-col items-end gap-2 sm:flex-row sm:items-center sm:justify-end sm:gap-4">
        {slow && (
          <p role="status" className="m-0 text-right font-brockmann text-sm leading-5 text-[#BDC3C2]">
            This bot is taking longer than usual. It should move on within a couple of minutes, or you can leave and start a new draft.
          </p>
        )}
        <LobbyButton variant="ghost" className="px-4 py-2 text-sm" disabled={busy} onClick={() => setOpen(true)}>
          Leave draft
        </LobbyButton>
      </div>

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent className="border-[#49474B] bg-[#0E0E0F] text-white sm:max-w-[420px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-brockmann">Leave this draft?</AlertDialogTitle>
            <AlertDialogDescription className="font-brockmann text-sm text-[#BDC3C2]">
              The draft carries on without you and your remaining picks are made for you. If you are the only real
              player in it, the draft is deleted. You can start or join a new game right away.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-[#49474B] bg-transparent font-brockmann text-white">Stay</AlertDialogCancel>
            <AlertDialogAction onClick={() => void leave()} className="bg-[#680AFF] font-brockmann text-white hover:bg-[#794DFF]">
              Leave draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Shown above the board for a player who left a started draft: they are only looking at the board now. */
export function LeftDraftNotice() {
  const navigate = useNavigate();
  return (
    <section
      role="status"
      className="flex flex-col items-center gap-3 rounded-lg border border-[#49474B] bg-[#0E0E0F] p-5 text-center"
    >
      <h2 className="m-0 font-brockmann text-xl font-medium text-white">You left this draft</h2>
      <p className="m-0 font-brockmann text-sm text-[#BDC3C2]">
        It carries on without you, and your remaining picks are made for you. You can start or join a new game any time.
      </p>
      <Button onClick={() => navigate('/play')} className="bg-[#680AFF] font-brockmann text-white hover:bg-[#794DFF]">
        Find a game
      </Button>
    </section>
  );
}
