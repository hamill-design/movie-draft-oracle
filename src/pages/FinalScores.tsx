import { resolveDraftTitle } from '@/utils/resolveDraftTitle';
import { useDraftDisplayTitle } from '@/hooks/useDraftDisplayTitle';
import { useEffect, useState, useMemo } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { Button } from '@/components/ui/button';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useDraftOperations } from '@/hooks/useDraftOperations';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { DraftPick } from '@/hooks/useDrafts';
import TeamRoster from '@/components/TeamRoster';
import ShareResultsButton from '@/components/ShareResultsButton';
import { calculateDetailedScore, BOX_OFFICE_FLOP_PENALTY } from '@/utils/scoreCalculator';
import RankBadge from '@/components/RankBadge';
import { storePendingDraft, getPendingDraft } from '@/utils/draftStorage';
import { AuthModal } from '@/components/AuthModal';
import { fetchOscarCacheMap, mergePicksOscarWithCache } from '@/utils/oscarPickSync';
import { mergeOscarStatusFromSources } from '@/utils/movieCategoryUtils';
import { socialShareImageMetaNodes } from '@/components/seo/SocialShareImageMeta';
import { dynamicOgImageUrl, OG_IMAGE_ALT, SITE_ORIGIN } from '@/config/socialShareMeta';
import DraftBoard from '@/components/DraftBoard';
import { FinalScoresPickOrder } from '@/components/FinalScoresPickOrder';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn, getCleanActorName } from '@/lib/utils';
import { DraftPageHeader } from '@/components/DraftPageHeader';
import { RatedResultsPanel } from '@/components/play/RatedResultsPanel';
import {
  buildDraftBoardModel,
  type DraftBoardParticipant,
} from '@/utils/finalScoresBoardModel';

type DetailView = 'roster' | 'board' | 'picks';

function parseDetailView(search: string): DetailView {
  const v = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('view');
  if (v === 'board' || v === 'picks') return v;
  return 'roster';
}

function buildSearchWithView(prevSearch: string, view: DetailView): string {
  const raw = prevSearch.startsWith('?') ? prevSearch.slice(1) : prevSearch;
  const p = new URLSearchParams(raw);
  if (view === 'roster') p.delete('view');
  else p.set('view', view);
  const q = p.toString();
  return q ? `?${q}` : '';
}

/** Below md: equal full-width tabs. Desktop: 127px pills. */
const FINAL_SCORES_VIEW_TAB_CLASS = cn(
  'flex min-h-0 min-w-0 flex-1 basis-0 overflow-hidden truncate',
  'rounded-none border-0 px-2 py-2.5 font-brockmann text-xs font-medium leading-4',
  'text-[var(--Text-Primary,#FCFFFF)] shadow-none bg-[var(--UI-Primary,#1D1D1F)] ring-0 ring-offset-0',
  'data-[state=active]:bg-[var(--Brand-Primary,#7142FF)] data-[state=active]:text-[var(--Text-Primary,#FCFFFF)]',
  'focus-visible:ring-2 focus-visible:ring-[#7142FF] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0E0E0F]',
  'sm:px-3 sm:text-sm sm:leading-5',
  'md:flex-none md:min-w-[127px] md:w-[127px] md:max-w-[127px] md:basis-[127px] md:px-6 md:py-3',
);

const FINAL_SCORES_VIEW_TABS_CLASS =
  'flex w-full max-w-full min-w-0 flex-col items-center justify-start md:max-w-none';

const FINAL_SCORES_VIEW_TAB_LIST_CLASS = cn(
  'flex h-auto w-full min-w-0 items-stretch justify-start gap-px overflow-hidden rounded-full',
  'border border-solid border-[var(--Item-Stroke,#49474B)] bg-[var(--Item-Stroke,#49474B)] p-0 text-[rgb(125,133,140)] shadow-none',
  'md:w-fit md:max-w-none',
);

interface TeamScore {
  playerName: string;
  picks: DraftPick[];
  averageScore: number;
  completedPicks: number;
  totalPicks: number;
  votePoints?: number;
  voteCount?: number;
  combinedScore?: number;
}

const FinalScores = () => {
  const { draftId } = useParams<{ draftId: string; }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading, isGuest, guestSession, getOrCreateGuestSession } = useAuth();
  const { getDraftWithPicks, autoSaveDraft } = useDraftOperations();
  const { toast } = useToast();
  
  const [draft, setDraft] = useState<any>(null);
  // Spec drafts can carry their id as the title; this resolves it to the spec draft's real name
  const displayTitle = useDraftDisplayTitle(draft);
  const [picks, setPicks] = useState<DraftPick[]>([]);
  const [teamScores, setTeamScores] = useState<TeamScore[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [enrichingScores, setEnrichingScores] = useState(false);
  const [selectedTeam, setSelectedTeam] = useState<string>('');
  const [hoveredTeam, setHoveredTeam] = useState<string>('');
  const [isPublicView, setIsPublicView] = useState(false);
  const [votes, setVotes] = useState<{ voted_participant_id: string | null; voted_player_name: string | null; voter_user_id: string | null; voter_guest_session_id: string | null }[]>([]);
  const [draftParticipants, setDraftParticipants] = useState<DraftBoardParticipant[]>([]);
  const [localVotesFromState, setLocalVotesFromState] = useState<Record<string, string> | null>(null);
  // The sign-in popup for "Login to Save"; `saveDraftOnSignIn` says whether a stashed draft should be saved to the account.
  const [authOpen, setAuthOpen] = useState(false);
  const [saveDraftOnSignIn, setSaveDraftOnSignIn] = useState(false);

  const votingMeta = useMemo(() => {
    if (!draft) return null;
    const ends = draft.voting_ends_at as string | null | undefined;
    const allowPub = Boolean(draft.allow_public_voting);
    if (ends == null && !allowPub) return null;
    return {
      voting_ends_at: ends ?? null,
      allow_public_voting: allowPub,
      is_multiplayer: Boolean(draft.is_multiplayer),
    };
  }, [draft?.voting_ends_at, draft?.allow_public_voting, draft?.is_multiplayer]);

  const votingOpen =
    votingMeta != null &&
    (votingMeta.voting_ends_at == null || Date.now() < new Date(votingMeta.voting_ends_at).getTime());

  useEffect(() => {
    if (!draftId) {
      navigate('/');
      return;
    }
    const urlParams = new URLSearchParams(window.location.search);
    const isPublic = urlParams.get('public') === 'true';
    setIsPublicView(isPublic);
    fetchDraftData();
  }, [draftId]);

  useEffect(() => {
    if (!draftId || !votingMeta) return;
    const load = async () => {
      try {
        if (guestSession) await supabase.rpc('set_guest_session_context', { session_id: guestSession.id });
        const { data, error } = await supabase.from('draft_votes').select('voted_participant_id, voted_player_name, voter_user_id, voter_guest_session_id').eq('draft_id', draftId);
        if (!error) setVotes(data ?? []);
      } catch {
        setVotes([]);
      }
    };
    load();
  }, [draftId, votingMeta, guestSession]);

  useEffect(() => {
    if (!draftId || !draft?.is_multiplayer) return;
    const load = async () => {
      try {
        if (guestSession) await supabase.rpc('set_guest_session_context', { session_id: guestSession.id });
        const { data, error } = await supabase
          .from('draft_participants')
          .select('id, participant_name, is_ai, user_id, guest_participant_id, created_at')
          .eq('draft_id', draftId)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true });
        if (!error) setDraftParticipants(data ?? []);
        else setDraftParticipants([]);
      } catch {
        setDraftParticipants([]);
      }
    };
    load();
  }, [draftId, draft?.is_multiplayer, guestSession]);

  useEffect(() => {
    if (isPublicView && !user && votingMeta?.allow_public_voting && votingOpen) {
      getOrCreateGuestSession();
    }
  }, [isPublicView, user, votingMeta?.allow_public_voting, votingOpen, getOrCreateGuestSession]);

  // Redirect old public vote link to dedicated vote page when voting is still open
  useEffect(() => {
    if (draftId && isPublicView && votingMeta?.allow_public_voting && votingOpen) {
      navigate(`/vote/${draftId}`, { replace: true });
    }
  }, [draftId, isPublicView, votingMeta?.allow_public_voting, votingOpen, navigate]);

  const fixUnknownPlayers = async (): Promise<DraftPick[] | null> => {
    try {
      const { data, error } = await supabase.functions.invoke('fix-unknown-players', {
        body: { draftId }
      });

      if (error) {
        console.error('Error fixing unknown players:', error);
        return null;
      }
      console.log('Fixed unknown players:', data);
      const { picks: refreshedPicks } = await getDraftWithPicks(draftId!);
      const rawPicks = refreshedPicks || [];
      const fixCacheMap = await fetchOscarCacheMap(supabase, rawPicks.map((p) => p.movie_id));
      const mergedAfterFix = mergePicksOscarWithCache<DraftPick>((rawPicks || []) as DraftPick[], fixCacheMap);
      setPicks(mergedAfterFix);
      const refreshedTeams = processTeamScores(mergedAfterFix);
      setTeamScores(refreshedTeams);
      if (refreshedTeams.length > 0) {
        setSelectedTeam(refreshedTeams[0].playerName);
      }
      return mergedAfterFix;
    } catch (error) {
      console.error('Error calling fix-unknown-players function:', error);
      return null;
    }
  };

  const fetchDraftData = async () => {
    try {
      setLoadingData(true);
      if (guestSession) {
        await supabase.rpc('set_guest_session_context', { session_id: guestSession.id });
      }
      let draftData: any;
      let picksData: any[] = [];
      
      // Check location state first - if draft data was passed via navigation, use it
      const stateData = location.state as any;
      if (stateData?.draftData && stateData?.picks) {
        // Use data from navigation state - no database query needed
        console.log('Using draft data from navigation state', {
          draftData: stateData.draftData,
          picksCount: stateData.picks?.length,
          localVotes: stateData.localVotes
        });
        const navCacheMap = await fetchOscarCacheMap(
          supabase,
          (stateData.picks || []).map((p: any) => p.movie_id)
        );
        const mergedNavPicks = mergePicksOscarWithCache<DraftPick>((stateData.picks || []) as DraftPick[], navCacheMap);
        setDraft(stateData.draftData);
        setPicks(mergedNavPicks);
        setLocalVotesFromState(stateData.localVotes ?? null);
        
        // Process initial team scores (may have 0 scores if no scoring data yet)
        const teams = processTeamScores(mergedNavPicks);
        console.log('Processed team scores:', teams);
        setTeamScores(teams);
        if (teams.length > 0) {
          setSelectedTeam(teams[0].playerName);
        }
        setLoadingData(false);
        
        // Check if picks need enrichment (don't have scoring data)
        const needsEnrichment = mergedNavPicks.some((pick: any) => 
          !pick.calculated_score && (!pick.rt_critics_score && !pick.imdb_rating && !pick.metacritic_score)
        );
        
        if (needsEnrichment) {
          autoEnrichMovieData(mergedNavPicks, navCacheMap).catch(err => {
            console.error('Background enrichment failed:', err);
          });
        }
        
        return;
      }
      
      // Check localStorage for local drafts (fallback when database save failed)
      if (draftId) {
        try {
          const localDraftKey = `local_draft_${draftId}`;
          const localDraftJson = localStorage.getItem(localDraftKey);
          if (localDraftJson) {
            const localDraft = JSON.parse(localDraftJson);
            if (localDraft.isLocal && localDraft.picks) {
              console.log('Using local draft data from localStorage');
              setDraft({
                id: localDraft.id,
                title: await resolveDraftTitle(localDraft.theme, localDraft.option, localDraft.title || localDraft.option),
                theme: localDraft.theme,
                option: localDraft.option,
                participants: localDraft.participants,
                categories: localDraft.categories,
                is_complete: localDraft.isComplete || localDraft.is_complete,
                isLocal: true
              });
              // Convert picks to DraftPick format, preserving scoring data
              const formattedPicks: DraftPick[] = localDraft.picks.map((pick: any, index: number) => {
                const pickWithScoring = pick as any;
                const movieId = pick.movie?.id;
                return {
                  id: String(movieId ?? `local_${index}`),
                  draft_id: localDraft.id,
                  player_id: typeof pick.playerId === 'number' ? pick.playerId : Number(pick.playerId) || 0,
                  player_name: pick.playerName,
                  movie_id: typeof movieId === 'number' ? movieId : Number(movieId) || 0,
                  movie_title: pick.movie?.title || '',
                  movie_year: pick.movie?.year ?? null,
                  movie_genre: pick.movie?.genre || 'Unknown',
                  category: pick.category,
                  pick_order: pick.pick_order || index + 1,
                  poster_path: pick.movie?.posterPath || pick.movie?.poster_path || null,
                  calculated_score: pickWithScoring.calculated_score ?? null,
                  rt_critics_score: pickWithScoring.rt_critics_score ?? null,
                  rt_audience_score: pickWithScoring.rt_audience_score ?? null,
                  imdb_rating: pickWithScoring.imdb_rating ?? null,
                  metacritic_score: pickWithScoring.metacritic_score ?? null,
                  movie_budget: pickWithScoring.movie_budget ?? null,
                  movie_revenue: pickWithScoring.movie_revenue ?? null,
                  oscar_status: pickWithScoring.oscar_status ?? null,
                  scoring_data_complete: pickWithScoring.scoring_data_complete ?? false
                } as DraftPick;
              });
              const localCacheMap = await fetchOscarCacheMap(
                supabase,
                formattedPicks.map((p: DraftPick) => p.movie_id)
              );
              const mergedLocalPicks = mergePicksOscarWithCache(formattedPicks, localCacheMap);
              setPicks(mergedLocalPicks);
              const teams = processTeamScores(mergedLocalPicks);
              setTeamScores(teams);
              if (teams.length > 0) {
                setSelectedTeam(teams[0].playerName);
              }
              setLoadingData(false);
              
              // Always enrich movies when loading from localStorage (they may be missing scores)
              autoEnrichMovieData(mergedLocalPicks, localCacheMap).catch(err => {
                console.error('Background enrichment failed:', err);
              });
              
              return;
            }
          }
        } catch (localError) {
          console.error('Error loading local draft:', localError);
          // Continue to try database fetch
        }
      }
      
      // Otherwise, fetch from database
      // For public views, use the "Anyone can view completed drafts" RLS policy
      // Query for completed drafts - this should work without authentication
      if (isPublicView) {
        const { data: publicDraft, error: draftError } = await supabase
          .from('drafts')
          .select('*')
          .eq('id', draftId!)
          .eq('is_complete', true)  // Filter by is_complete to match the RLS policy
          .single();
          
        if (draftError) {
          console.error('Failed to load completed draft:', {
            error: draftError,
            draftId,
            code: draftError.code,
            message: draftError.message
          });
          throw new Error('Failed to load public draft data');
        }
        
        const { data: publicPicks, error: picksError } = await supabase
          .from('draft_picks')
          .select('*')
          .eq('draft_id', draftId!)
          .order('pick_order');
          
        if (picksError) {
          console.error('Failed to load picks:', {
            error: picksError,
            draftId,
            code: picksError.code,
            message: picksError.message
          });
          throw new Error('Failed to load public draft data');
        }
        
        draftData = publicDraft;
        picksData = publicPicks || [];
      } else {
        try {
          const { draft: fetchedDraft, picks: fetchedPicks } = await getDraftWithPicks(draftId!, isPublicView);
          draftData = fetchedDraft;
          picksData = fetchedPicks || [];
        } catch (participantError) {
          // Fallback: completed drafts are viewable by anyone (RLS). Load as public so guests/participants don't get sent home on 500.
          console.warn('Participant fetch failed, retrying as completed-draft (public) load:', participantError);
          const { data: fallbackDraft, error: draftErr } = await supabase
            .from('drafts')
            .select('*')
            .eq('id', draftId!)
            .eq('is_complete', true)
            .maybeSingle();
          if (draftErr || !fallbackDraft) throw participantError;
          const { data: fallbackPicks, error: picksErr } = await supabase
            .from('draft_picks')
            .select('*')
            .eq('draft_id', draftId!)
            .order('pick_order');
          if (picksErr) throw participantError;
          draftData = fallbackDraft;
          picksData = fallbackPicks || [];
        }
      }
      
      const dbCacheMap = await fetchOscarCacheMap(
        supabase,
        (picksData || []).map((p) => p.movie_id)
      );
      const mergedDbPicks = mergePicksOscarWithCache<DraftPick>((picksData || []) as DraftPick[], dbCacheMap);

      setDraft(draftData);
      setPicks(mergedDbPicks);
      
      console.log('Fetched picks with scoring data:', mergedDbPicks?.map(p => ({
        title: p.movie_title,
        player_name: p.player_name,
        scoring_data_complete: (p as any).scoring_data_complete,
        calculated_score: (p as any).calculated_score,
        imdb_rating: (p as any).imdb_rating,
        rt_critics_score: (p as any).rt_critics_score
      })));

      // Check for unknown players and fix them
      const hasUnknownPlayers = mergedDbPicks?.some(pick => 
        pick.player_name === 'Unknown Player' || 
        pick.player_name === 'Unknown User' ||
        !pick.player_name
      );
      
      let picksForEnrich: DraftPick[] = mergedDbPicks;
      if (hasUnknownPlayers) {
        console.log('Found unknown players, attempting to fix...');
        const afterFix = await fixUnknownPlayers();
        if (afterFix) {
          picksForEnrich = afterFix;
        } else {
          const teams = processTeamScores(mergedDbPicks);
          setTeamScores(teams);
          if (teams.length > 0) {
            setSelectedTeam(teams[0].playerName);
          }
        }
      } else {
        const teams = processTeamScores(mergedDbPicks);
        setTeamScores(teams);
        if (teams.length > 0) {
          setSelectedTeam(teams[0].playerName);
        }
      }

      await autoEnrichMovieData(picksForEnrich, dbCacheMap);
    } catch (error) {
      console.error('Error fetching draft data:', error);
      toast({
        title: "Error",
        description: isPublicView ? "This draft is no longer available for public viewing" : "Failed to load draft data",
        variant: "destructive"
      });
      const isGuestUser = !user && guestSession;
      navigate(isPublicView || isGuestUser ? '/' : '/profile');
    } finally {
      setLoadingData(false);
    }
  };

  const backfillMovieGenres = async () => {
    console.log('Starting movie genre backfill...');
    
    try {
      const { data, error } = await supabase.functions.invoke('backfill-movie-genres');

      if (error) {
        console.error('Failed to backfill movie genres:', error);
      } else {
        console.log('Successfully backfilled movie genres:', data);
      }
    } catch (error) {
      console.error('Error during genre backfill:', error);
    }
  };

  const fixMovieYears = async () => {
    console.log('Starting movie year fix...');
    
    try {
      const { data, error } = await supabase.functions.invoke('fix-movie-years');

      if (error) {
        console.error('Failed to fix movie years:', error);
      } else {
        console.log('Successfully fixed movie years:', data);
      }
    } catch (error) {
      console.error('Error during year fix:', error);
    }
  };


  const autoEnrichMovieData = async (
    picksData: DraftPick[],
    oscarCacheMap?: Map<number, string>
  ) => {
    const cacheMap =
      oscarCacheMap ??
      (await fetchOscarCacheMap(
        supabase,
        picksData.map((p) => p.movie_id)
      ));

    // First, fix any incorrect movie years
    await fixMovieYears();
    
    // Then, backfill any missing genres
    await backfillMovieGenres();

    // Check for movies that need enrichment:
    // - Missing calculated_score (most important)
    // - Missing RT/IMDB/Metacritic data
    // - Missing poster_path
    const moviesToEnrich = picksData.filter(pick => {
      const pickWithScoring = pick as any;
      // Always enrich if calculated_score is missing or 0
      if (!pickWithScoring.calculated_score || pickWithScoring.calculated_score === 0) {
        return true;
      }
      // Also enrich if the poster is missing, or if there is no rating data at all. A single missing rating is NOT a
      // reason (Rotten Tomatoes stopped coming back from the data source, and some films have no Metacritic score), or
      // the page would re-score every pick each time it is opened.
      const hasAnyRating = !!(pickWithScoring.rt_critics_score || pickWithScoring.imdb_rating || pickWithScoring.metacritic_score);
      return !hasAnyRating || !pickWithScoring.poster_path;
    });
    
    console.log('Auto-enriching movies:', moviesToEnrich.length, 'Total picks:', picksData.length);
    
    if (moviesToEnrich.length === 0) {
      console.log('All movies already have scoring data');
      return;
    }

    // Set loading state for enrichment
    setEnrichingScores(true);

    // Silently enrich in background
    try {
      // Create a copy of picks to update
      const enrichedPicks = [...picksData];
      
      // Process movies one by one to avoid rate limiting
      for (let i = 0; i < moviesToEnrich.length; i++) {
        const pick = moviesToEnrich[i];
        console.log(`Auto-processing movie: ${pick.movie_title} (${pick.movie_year})`);
        
        const { data, error } = await supabase.functions.invoke('enrich-movie-data', {
          body: {
            movieId: pick.movie_id,
            movieTitle: pick.movie_title,
            movieYear: pick.movie_year
          }
        });

        if (error) {
          console.error(`Error enriching ${pick.movie_title}:`, error);
        } else if (data?.enrichmentData || data?.success) {
          console.log(`Successfully enriched ${pick.movie_title}:`, data);
          
          // Find the pick in our array and update it
          const pickIndex = enrichedPicks.findIndex(p => p.id === pick.id);
          if (pickIndex !== -1) {
            const enrichmentData = data.enrichmentData || data;
            const enrichedPick = enrichedPicks[pickIndex] as any;
            
            enrichedPick.rt_critics_score = enrichmentData.rtCriticsScore || enrichmentData.rt_critics_score || enrichedPick.rt_critics_score || null;
            enrichedPick.metacritic_score = enrichmentData.metacriticScore || enrichmentData.metacritic_score || enrichedPick.metacritic_score || null;
            enrichedPick.imdb_rating = enrichmentData.imdbRating || enrichmentData.imdb_rating || enrichedPick.imdb_rating || null;
            enrichedPick.movie_budget = enrichmentData.budget || enrichmentData.movie_budget || enrichedPick.movie_budget || null;
            enrichedPick.movie_revenue = enrichmentData.revenue || enrichmentData.movie_revenue || enrichedPick.movie_revenue || null;
            const omdbOscar =
              enrichmentData.oscarStatus ??
              enrichmentData.oscar_status ??
              'none';
            const mid =
              typeof enrichedPick.movie_id === 'number'
                ? enrichedPick.movie_id
                : Number(enrichedPick.movie_id);
            const fromCache =
              Number.isFinite(mid) && mid > 0 ? cacheMap.get(mid) : undefined;
            const mergedOscar = mergeOscarStatusFromSources(
              enrichedPick.oscar_status,
              omdbOscar,
              fromCache
            );
            enrichedPick.oscar_status = mergedOscar.oscar_status;
            enrichedPick.poster_path = enrichmentData.posterPath || enrichmentData.poster_path || enrichedPick.poster_path || null;
            
            // Use calculatedScore from response, or calculate it ourselves if missing
            let calculatedScore = enrichmentData.calculatedScore || enrichmentData.calculated_score;
            
            if (!calculatedScore && (enrichedPick.rt_critics_score || enrichedPick.imdb_rating || enrichedPick.metacritic_score)) {
              // Calculate score manually if not provided using consensus scoring
              
              // Box Office - Hybrid ROI-based formula
              let boxOfficeScore = 0;
              let boxOfficeFlop = false;
              if (enrichedPick.movie_budget && enrichedPick.movie_revenue && enrichedPick.movie_budget > 0) {
                const profit = enrichedPick.movie_revenue - enrichedPick.movie_budget;
                if (profit <= 0) {
                  boxOfficeScore = 0; // Flops get 0; penalized below
                  boxOfficeFlop = true;
                } else {
                  const roiPercent = (profit / enrichedPick.movie_budget) * 100;
                  if (roiPercent <= 100) {
                    // Linear scaling: 0-100% ROI → 0-60 points (2x return = 60 points)
                    boxOfficeScore = 60 * (roiPercent / 100);
                  } else {
                    // Logarithmic scaling: >100% ROI → 60-100 points (diminishing returns)
                    boxOfficeScore = 60 + 40 * (1 - Math.exp(-(roiPercent - 100) / 200));
                  }
                }
              }
              
              // Convert scores to 0-100 scale
              const rtCriticsScore = enrichedPick.rt_critics_score || 0;
              const metacriticScore = enrichedPick.metacritic_score || 0;
              const imdbScore = enrichedPick.imdb_rating ? (enrichedPick.imdb_rating / 10) * 100 : 0;
              
              // Layer 1: Calculate Critics Score (Internal Consensus)
              let criticsRawAvg = 0;
              let criticsScore = 0;
              if (rtCriticsScore && metacriticScore) {
                criticsRawAvg = (rtCriticsScore + metacriticScore) / 2;
                const criticsInternalDiff = Math.abs(rtCriticsScore - metacriticScore);
                const criticsInternalModifier = Math.max(0, 1 - (criticsInternalDiff / 200));
                criticsScore = criticsRawAvg * criticsInternalModifier;
              } else if (rtCriticsScore) {
                criticsRawAvg = rtCriticsScore;
                criticsScore = rtCriticsScore;
              } else if (metacriticScore) {
                criticsRawAvg = metacriticScore;
                criticsScore = metacriticScore;
              }
              
              // Layer 2: Calculate Audience Score (IMDB only, no Letterboxd)
              let audienceRawAvg = 0;
              let audienceScore = 0;
              if (imdbScore) {
                audienceRawAvg = imdbScore;
                audienceScore = imdbScore;
              }
              
              // Layer 3: Calculate Final Critical Score (Cross-Category Consensus)
              let criticalScore = 0;
              if (criticsRawAvg > 0 && audienceRawAvg > 0) {
                // Use RAW averages for consensus calculation
                const criticsAudienceDiff = Math.abs(criticsRawAvg - audienceRawAvg);
                const consensusModifier = Math.max(0, 1 - (criticsAudienceDiff / 200));
                
                // Weighted average of penalized scores (50/50)
                const weightedAvg = (criticsScore * 0.5) + (audienceScore * 0.5);
                criticalScore = weightedAvg * consensusModifier;
              } else if (criticsScore > 0) {
                criticalScore = criticsScore;
              } else if (audienceScore > 0) {
                criticalScore = audienceScore;
              }
              
              // Fixed weights: 20% Box Office, 80% Critical Score
              let boxOfficeWeight = 0.20;
              let criticalWeight = 0.80;
              
              if (boxOfficeScore > 0 && criticalScore > 0) {
                // Both available: use fixed 20/80 split
                boxOfficeWeight = 0.20;
                criticalWeight = 0.80;
              } else if (boxOfficeScore > 0) {
                // Only Box Office available
                boxOfficeWeight = 1.0;
                criticalWeight = 0;
              } else if (criticalScore > 0) {
                // Only Critical Score available
                boxOfficeWeight = 0;
                criticalWeight = 1.0;
              }
              
              // Calculate final average with fixed weights
              let averageScore = 0;
              if (boxOfficeScore > 0 && criticalScore > 0) {
                averageScore = (boxOfficeScore * boxOfficeWeight) + (criticalScore * criticalWeight);
              } else if (boxOfficeScore > 0) {
                averageScore = boxOfficeScore;
              } else if (criticalScore > 0) {
                averageScore = criticalScore;
              }
              
              // Add Oscar bonus
              let oscarBonus = 0;
              if (enrichedPick.oscar_status === 'winner') {
                oscarBonus = 6;
              } else if (enrichedPick.oscar_status === 'nominee') {
                oscarBonus = 3;
              }
              
              calculatedScore =
                Math.round(
                  (averageScore + oscarBonus - (boxOfficeFlop ? BOX_OFFICE_FLOP_PENALTY : 0)) * 100
                ) / 100;
            }
            
            enrichedPick.calculated_score = calculatedScore || null;
            enrichedPick.scoring_data_complete = enrichmentData.scoringComplete !== undefined 
              ? enrichmentData.scoringComplete 
              : (enrichmentData.scoring_data_complete !== undefined ? enrichmentData.scoring_data_complete : false);
            
            console.log(`Updated ${pick.movie_title} - calculated_score:`, enrichedPick.calculated_score);
          }
        }

        // Small delay to avoid overwhelming the APIs
        if (i < moviesToEnrich.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }

      const picksAfterCache = mergePicksOscarWithCache<DraftPick>(enrichedPicks, cacheMap);

      // Update state with enriched picks (don't try to fetch from database for local drafts)
      setPicks(picksAfterCache);

      // Recalculate team scores with enriched data
      const refreshedTeams = processTeamScores(picksAfterCache);
      setTeamScores(refreshedTeams);
      
      console.log('Updated picks with scores:', picksAfterCache.map((p: any) => ({
        title: p.movie_title,
        calculated_score: p.calculated_score
      })));

    } catch (error) {
      console.error('Error auto-enriching movie data:', error);
    } finally {
      // Clear loading state when enrichment completes
      setEnrichingScores(false);
    }
  };

  const voteCountByPlayerName = useMemo(() => {
    const map = new Map<string, number>();
    if (localVotesFromState && Object.keys(localVotesFromState).length > 0) {
      Object.values(localVotesFromState).forEach(votedFor => {
        map.set(votedFor, (map.get(votedFor) ?? 0) + 1);
      });
      return map;
    }
    const participantIdToName = new Map<string, string>();
    draftParticipants.forEach(p => participantIdToName.set(p.id, p.participant_name));
    votes.forEach(v => {
      const name = v.voted_player_name ?? (v.voted_participant_id ? participantIdToName.get(v.voted_participant_id) : null);
      if (name) map.set(name, (map.get(name) ?? 0) + 1);
    });
    return map;
  }, [votes, draftParticipants, localVotesFromState]);

  const teamScoresWithVotes = useMemo(() => {
    const n = teamScores.length;
    if (n === 0) return teamScores;
    const withCounts = teamScores.map(t => ({ ...t, voteCount: voteCountByPlayerName.get(t.playerName) ?? 0 }));
    const totalVotes = withCounts.reduce((s, t) => s + (t.voteCount ?? 0), 0);
    if (totalVotes === 0) {
      return teamScores.map(t => ({ ...t, voteCount: 0, votePoints: 0, combinedScore: t.averageScore }))
        .sort((a, b) => b.averageScore - a.averageScore);
    }
    const byCount = [...withCounts].sort((a, b) => b.voteCount! - a.voteCount!);
    const rankByPlayer = new Map<string, number>();
    let rank = 1;
    for (let i = 0; i < byCount.length; i++) {
      if (i > 0 && byCount[i].voteCount! < byCount[i - 1].voteCount!) rank = i + 1;
      rankByPlayer.set(byCount[i].playerName, rank);
    }
    const rankGroups = new Map<number, string[]>();
    rankByPlayer.forEach((r, name) => {
      if (!rankGroups.has(r)) rankGroups.set(r, []);
      rankGroups.get(r)!.push(name);
    });
    const votePointsByPlayer = new Map<string, number>();
    const pointsForRank = (r: number) => (n - r) / (n - 1) * 10;
    rankGroups.forEach((names, startRank) => {
      const endRank = startRank + names.length - 1;
      let sum = 0;
      for (let r = startRank; r <= endRank; r++) sum += pointsForRank(r);
      const avg = sum / names.length;
      names.forEach(name => votePointsByPlayer.set(name, Math.round(avg * 100) / 100));
    });
    return withCounts
      .map(t => ({
        ...t,
        votePoints: votePointsByPlayer.get(t.playerName) ?? 0,
        combinedScore: t.averageScore + (votePointsByPlayer.get(t.playerName) ?? 0)
      }))
      .sort((a, b) => (b.combinedScore ?? b.averageScore) - (a.combinedScore ?? a.averageScore));
  }, [teamScores, voteCountByPlayerName]);

  const draftBoardModel = useMemo(
    () => buildDraftBoardModel(draft, picks, draftParticipants, { includeMovieYear: false }),
    [draft, picks, draftParticipants]
  );

  const detailView = parseDetailView(location.search);

  const handleDetailViewChange = (v: string) => {
    const next: DetailView = v === 'board' || v === 'picks' ? v : 'roster';
    navigate(
      { pathname: location.pathname, search: buildSearchWithView(location.search, next) },
      { replace: true }
    );
  };

  const processTeamScores = (picksData: DraftPick[]): TeamScore[] => {
    const teamMap = new Map<string, DraftPick[]>();

    // Group picks by player
    picksData.forEach(pick => {
      if (!teamMap.has(pick.player_name)) {
        teamMap.set(pick.player_name, []);
      }
      teamMap.get(pick.player_name)!.push(pick);
    });

    // Calculate team scores
    const teams: TeamScore[] = [];
    teamMap.forEach((playerPicks, playerName) => {
      // Recalculate scores for each pick using current calculation logic
      const recalculatedScores = playerPicks
        .map(pick => {
          const pickWithScoring = pick as any;
          // Only recalculate if we have scoring data
          if (pickWithScoring.movie_budget || pickWithScoring.rt_critics_score || 
              pickWithScoring.imdb_rating || pickWithScoring.metacritic_score) {
            const scoringData = {
              budget: pickWithScoring.movie_budget,
              revenue: pickWithScoring.movie_revenue,
              rtCriticsScore: pickWithScoring.rt_critics_score,
              rtAudienceScore: pickWithScoring.rt_audience_score,
              metacriticScore: pickWithScoring.metacritic_score,
              imdbRating: pickWithScoring.imdb_rating,
              oscarStatus: pickWithScoring.oscar_status
            };
            const scoreBreakdown = calculateDetailedScore(scoringData);
            return scoreBreakdown.finalScore;
          }
          return null;
        })
        .filter((score): score is number => score !== null && score !== undefined);
      
      // DEBUG: Log detailed calculation for each player
      console.log(`\n=== Score Calculation Debug: ${playerName} ===`);
      console.log(`Total picks: ${playerPicks.length}`);
      console.log(`Recalculated scores:`, recalculatedScores);
      console.log(`Number of valid scores: ${recalculatedScores.length}`);
      
      const sum = recalculatedScores.reduce((sum: number, score: number) => sum + score, 0);
      console.log(`Sum of recalculated scores: ${sum.toFixed(2)}`);
      
      const averageScore = recalculatedScores.length > 0 
        ? recalculatedScores.reduce((sum: number, score: number) => sum + score, 0) / recalculatedScores.length
        : 0;
      
      console.log(`Calculated average: ${averageScore.toFixed(2)}`);
      console.log(`Calculation: (${recalculatedScores.join(' + ')}) / ${recalculatedScores.length} = ${averageScore.toFixed(2)}`);
      console.log(`=== End Debug: ${playerName} ===\n`);

      teams.push({
        playerName,
        picks: playerPicks,
        averageScore,
        completedPicks: recalculatedScores.length,
        totalPicks: playerPicks.length
      });
    });

    // Sort by average score (descending)
    return teams.sort((a, b) => b.averageScore - a.averageScore);
  };

  const handleAuthRedirect = async () => {
    const draftData = getDraftDataForSave();
    if (!draftData) {
      console.error('No draft data available to save');
      setSaveDraftOnSignIn(false);
      setAuthOpen(true);
      return;
    }

    const returnPath = `/final-scores/${draftId}`;
    let savedDraftId = draftId || null;

    // Stash the draft in the browser and open the sign-in popup right away. Signing in with Google leaves
    // the site and comes back, and this stash is how the draft survives that trip. (It is stashed again below
    // once the database copy exists, so it carries that draft's id.)
    storePendingDraft(draftData, savedDraftId, returnPath);
    setSaveDraftOnSignIn(true);
    setAuthOpen(true);

    // Try to save draft to database if not already saved
    // Check if draft exists in database by trying to fetch it
    if (draftId) {
      try {
        const { data: existingDraft } = await supabase
          .from('drafts')
          .select('id')
          .eq('id', draftId)
          .maybeSingle();

        if (!existingDraft) {
          // Draft doesn't exist in DB, try to save it
          try {
            savedDraftId = await autoSaveDraft(draftData, undefined);
            console.log('Saved draft to database before redirect:', savedDraftId);
          } catch (saveError) {
            console.warn('Failed to save draft to database before redirect:', saveError);
            // Continue anyway - will rely on localStorage backup
          }
        } else {
          // Draft exists, might need to update it
          try {
            await autoSaveDraft(draftData, draftId);
            console.log('Updated draft in database before redirect:', draftId);
          } catch (updateError) {
            console.warn('Failed to update draft in database before redirect:', updateError);
            // Continue anyway - will rely on localStorage backup
          }
        }
      } catch (checkError) {
        console.warn('Failed to check if draft exists in database:', checkError);
        // Continue anyway - will rely on localStorage backup
      }
    } else {
      // No draftId, try to create new draft
      try {
        savedDraftId = await autoSaveDraft(draftData, undefined);
        console.log('Created draft in database before redirect:', savedDraftId);
      } catch (createError) {
        console.warn('Failed to create draft in database before redirect:', createError);
        // Continue anyway - will rely on localStorage backup
      }
    }

    // Update the localStorage backup with the saved draft's id, unless they already signed in and used it up.
    if (getPendingDraft()) {
      storePendingDraft(draftData, savedDraftId, returnPath);
    }
  };

  const getDraftDataForSave = () => {
    if (!draft) return null;
    
    return {
      title: displayTitle || draft.title,
      theme: draft.theme,
      option: draft.option,
      participants: draft.participants,
      categories: draft.categories,
      picks: picks.map(pick => {
        const pickWithScoring = pick as any;
        return {
          playerId: pick.player_id,
          playerName: pick.player_name,
          movie: {
            id: pick.movie_id,
            title: pick.movie_title,
            year: pick.movie_year,
            genre: pick.movie_genre,
            posterPath: pick.poster_path
          },
          category: pick.category,
          // Include scoring data if available
          calculated_score: pickWithScoring.calculated_score ?? null,
          rt_critics_score: pickWithScoring.rt_critics_score ?? null,
          rt_audience_score: pickWithScoring.rt_audience_score ?? null,
          imdb_rating: pickWithScoring.imdb_rating ?? null,
          metacritic_score: pickWithScoring.metacritic_score ?? null,
          movie_budget: pickWithScoring.movie_budget ?? null,
          movie_revenue: pickWithScoring.movie_revenue ?? null,
          oscar_status: pickWithScoring.oscar_status ?? null,
          scoring_data_complete: pickWithScoring.scoring_data_complete ?? false
        };
      }),
      isComplete: draft.is_complete
    };
  };

  if (loading || loadingData) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{background: 'linear-gradient(140deg, #100029 16%, #160038 50%, #100029 83%)'}}>
        <div style={{color: 'var(--Text-Primary, #FCFFFF)', fontSize: '20px', fontFamily: 'Brockmann'}}>
          Loading...
        </div>
      </div>
    );
  }

  // Allow viewing final scores without authentication for social sharing
  if (!draft) {
    return null;
  }

  const pageTitle = displayTitle ? `Movie Drafter - ${displayTitle} Final Scores` : 'Movie Drafter - Final Scores';
  const pageDescription = displayTitle 
    ? `Final scores for the “${displayTitle}” movie drafting game on Movie Drafter—see who won your fantasy movie draft.`
    : 'Final scores for your movie drafting game on Movie Drafter—see who won your fantasy movie draft.';
  const canonicalScores = `${SITE_ORIGIN}/final-scores/${draftId}`;
  const scoresHeadline = displayTitle || 'Movie draft';
  const shareOgUrl = dynamicOgImageUrl({
    title: `Final scores: ${scoresHeadline}`,
    subtitle: 'See who won on Movie Drafter',
  });
  const shareOgAlt = `Final scores for the Movie Drafter draft “${scoresHeadline}”`.slice(0, 200);

  return (
    <>
      <Helmet>
        <title>{pageTitle}</title>
        <meta name="description" content={pageDescription} />
        <link rel="canonical" href={canonicalScores} />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={pageDescription} />
        <meta property="og:url" content={canonicalScores} />
        {socialShareImageMetaNodes({ imageUrl: shareOgUrl, imageAlt: shareOgAlt || OG_IMAGE_ALT })}
        <meta name="twitter:title" content={pageTitle} />
        <meta name="twitter:description" content={pageDescription} />
      </Helmet>
      <div className="min-h-screen" style={{background: 'linear-gradient(140deg, #100029 16%, #160038 50%, #100029 83%)'}}>
        <div className="container mx-auto px-4 py-8">
        {/* Header */}
        <DraftPageHeader
          label="FINAL SCORES"
          option={draft.option}
          theme={draft.theme}
          specDraftName={displayTitle || null}
        />

        {/* Leaderboard points (rated public games only; renders nothing otherwise) */}
        <RatedResultsPanel draftId={draftId} />

        {/* Action Buttons */}
        <div className="flex flex-col md:flex-row items-center md:items-stretch justify-center gap-3 mb-8">
          {/* Save Draft Button for Guest Users and Anonymous Viewers */}
          {(isGuest || isPublicView) && !user && (
            <Button
              onClick={handleAuthRedirect}
              className="bg-yellow-400 hover:bg-yellow-500 text-black w-full md:w-auto !h-auto"
              style={{
                fontSize: '16px',
                fontFamily: 'Brockmann',
                fontWeight: '600',
                lineHeight: '24px',
                letterSpacing: '0.32px',
                alignSelf: 'stretch',
                height: 'auto'
              }}
            >
              Login to Save
            </Button>
          )}

          {/* Share Results Button */}
          {teamScores.length > 0 && (
            <ShareResultsButton
              draftTitle={displayTitle}
              teamScores={teamScores}
              picks={picks}
              draftId={draftId!}
              isPublicView={isPublicView}
              votingOpen={votingOpen}
            />
          )}
        </div>



        <div className="space-y-6">
          {/* Leaderboard */}
          <div className="w-full p-6 bg-greyscale-purp-900 rounded-card flex flex-col gap-6" style={{boxShadow: 'var(--shadow-card-glow)'}}>
            <div className="self-stretch flex flex-col justify-center items-center gap-2">
              <div className="text-center flex flex-col text-greyscale-blue-100 text-2xl font-brockmann font-bold leading-8 tracking-[0.96px]">
                FINAL SCORES
              </div>
            </div>
            <div className="self-stretch flex flex-col gap-4">
              {teamScoresWithVotes.map((team, index) => {
                const isSelected = selectedTeam === team.playerName;
                const isHovered = hoveredTeam === team.playerName;
                const topMovie = team.picks
                  .filter(pick => (pick as any).calculated_score > 0)
                  .sort((a, b) => (b as any).calculated_score - (a as any).calculated_score)[0];
                const scoreSubtitle = topMovie
                  ? `Top Movie: ${topMovie.movie_title}`
                  : `${team.completedPicks}/${team.totalPicks} movies scored`;

                return (
                  <div
                    key={team.playerName}
                    onClick={() => setSelectedTeam(team.playerName)}
                    onMouseEnter={() => setHoveredTeam(team.playerName)}
                    onMouseLeave={() => setHoveredTeam('')}
                    className={`self-stretch py-4 pl-4 pr-6 rounded-[8px] flex items-center gap-4 cursor-pointer transition-colors ${
                      isSelected 
                        ? 'bg-brand-primary' 
                        : isHovered 
                          ? 'bg-greyscale-purp-800' 
                          : 'bg-greyscale-purp-850'
                    }`}
                    style={{
                      outline: isSelected 
                        ? 'none' 
                        : '1px solid #49474B',
                      outlineOffset: '-1px'
                    }}
                  >
                    {/* Badge */}
                    <RankBadge rank={index + 1} size={32} className="shrink-0" />
                    <div className="min-w-0 flex-1 pb-0.5 flex flex-col gap-0.5 overflow-hidden">
                      <div
                        className="truncate text-greyscale-blue-100 text-base font-brockmann font-semibold leading-6 tracking-[0.32px] md:line-clamp-3 md:whitespace-normal"
                        title={team.playerName}
                      >
                        {team.playerName}
                      </div>
                      <div
                        className={`truncate text-sm font-brockmann font-normal leading-5 ${
                          isSelected ? 'text-greyscale-blue-100' : 'text-greyscale-blue-300'
                        }`}
                        title={scoreSubtitle}
                      >
                        {scoreSubtitle}
                      </div>
                    </div>
                    <div className="shrink-0 flex flex-col items-end">
                      <div className={`text-right flex flex-col items-end text-[32px] font-brockmann font-bold leading-9 tracking-[1.28px] ${
                        isSelected ? 'text-greyscale-blue-100' : 'text-purple-300'
                      }`}>
                        {enrichingScores && team.averageScore === 0 ? (
                          <RefreshCw className="animate-spin" size={28} />
                        ) : (
                          (team.combinedScore ?? team.averageScore).toFixed(2)
                        )}
                      </div>
                      {(team.votePoints ?? 0) > 0 && (
                        <div className="text-greyscale-blue-300 text-xs font-brockmann mt-0.5">+{team.votePoints?.toFixed(1)} vote</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <Tabs value={detailView} onValueChange={handleDetailViewChange} className={FINAL_SCORES_VIEW_TABS_CLASS}>
            <TabsList className={FINAL_SCORES_VIEW_TAB_LIST_CLASS}>
              <TabsTrigger value="roster" className={FINAL_SCORES_VIEW_TAB_CLASS}>
                Roster
              </TabsTrigger>
              <TabsTrigger value="board" className={FINAL_SCORES_VIEW_TAB_CLASS}>
                Draft Board
              </TabsTrigger>
              <TabsTrigger value="picks" className={FINAL_SCORES_VIEW_TAB_CLASS}>
                Pick Order
              </TabsTrigger>
            </TabsList>

            <TabsContent value="roster" className="mt-4 w-full max-w-full outline-none focus-visible:ring-0">
              {selectedTeam && teamScoresWithVotes.find(t => t.playerName === selectedTeam) ? (
                <TeamRoster
                  playerName={selectedTeam}
                  picks={teamScoresWithVotes.find(t => t.playerName === selectedTeam)!.picks}
                  teamRank={teamScoresWithVotes.findIndex(t => t.playerName === selectedTeam) + 1}
                />
              ) : (
                <p className="text-greyscale-blue-300 text-sm font-brockmann text-center py-6 m-0">
                  Select a player from the leaderboard to view their roster.
                </p>
              )}
            </TabsContent>

            <TabsContent value="board" className="mt-4 w-full max-w-full outline-none focus-visible:ring-0">
              <DraftBoard
                players={draftBoardModel.boardPlayers}
                categories={draftBoardModel.boardCategories}
                picks={draftBoardModel.boardPicks}
                theme={draft.theme ?? ''}
                draftOption={
                  draft.theme === 'people' ? getCleanActorName(draft.option ?? '') : (draft.option ?? '')
                }
                showScores
              />
            </TabsContent>

            <TabsContent value="picks" className="mt-4 w-full max-w-full outline-none focus-visible:ring-0">
              <FinalScoresPickOrder picks={picks} enrichingScores={enrichingScores} />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>

    <AuthModal
      open={authOpen}
      onOpenChange={setAuthOpen}
      returnTo={`/final-scores/${draftId}`}
      saveDraft={saveDraftOnSignIn}
      intro="Sign up to save drafts permanently and access them from any device."
    />
    </>
  );
};

export default FinalScores;
