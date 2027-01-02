import React, { useState, useEffect, useMemo } from 'react';
import {
  collection,
  query,
  where,
  onSnapshot,
  addDoc,
  updateDoc,
  doc,
  serverTimestamp,
  getDocs,
} from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import {
  AppSettings,
  Booking,
  ExamSlot,
  SwapRequest,
  SwapOffer,
  UserProfile,
} from '../types';
import {
  ArrowLeftRight,
  Clock,
  Send,
  Globe,
  Search,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Trash2,
  Copy,
  Check,
  RefreshCw,
  UserCheck,
  Calendar,
  Layers,
  ChevronDown,
} from 'lucide-react';
import {
  getRemainingSwaps,
  isSlotEligibleForSwap,
  hasConflictWithUserBookings,
  executeAtomicSwap,
  generateSwapCode,
} from '../utils/swapUtils';
import { normalizeObserverType, formatObserverTypeWithRank, isSuperAdminUser } from '../utils/observerRanks';
import { handleFirestoreError, OperationType } from '../utils/errorHandlers';

interface ObserverSwapHubProps {
  bookings: Booking[];
  slots: ExamSlot[];
  globalSettings: AppSettings | null;
  serverNowMs: number;
}

export default function ObserverSwapHub({
  bookings,
  slots,
  globalSettings,
  serverNowMs,
}: ObserverSwapHubProps) {
  const { profile } = useAuth();
  const [activeTab, setActiveTab] = useState<'create' | 'market' | 'incoming' | 'my_requests'>('market');
  const [swapRequests, setSwapRequests] = useState<SwapRequest[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(true);

  // Creation form state
  const [selectedBookingId, setSelectedBookingId] = useState<string>('');
  const [swapMode, setSwapMode] = useState<'public' | 'direct'>('public');
  const [directSearchQuery, setDirectSearchQuery] = useState('');
  const [directSearchCode, setDirectSearchCode] = useState('');
  const [directFoundPeers, setDirectFoundPeers] = useState<UserProfile[]>([]);
  const [selectedPeer, setSelectedPeer] = useState<UserProfile | null>(null);
  const [isSearchingPeer, setIsSearchingPeer] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Proposal modal for public market offers
  const [offeringRequest, setOfferingRequest] = useState<SwapRequest | null>(null);
  const [offerBookingId, setOfferBookingId] = useState<string>('');

  const mySwapCode = useMemo(() => {
    if (profile?.swap_code) return profile.swap_code;
    return profile?.uid ? generateSwapCode(profile.uid) : 'SW-0000';
  }, [profile]);

  const remainingSwaps = useMemo(() => {
    return getRemainingSwaps(profile, globalSettings);
  }, [profile, globalSettings]);

  const maxSwaps = globalSettings?.swap_max_per_observer ?? 2;
  const myCanonicalType = normalizeObserverType(profile?.observer_type);

  // Active bookings filter
  const myActiveBookings = useMemo(() => {
    return bookings.filter(b => {
      const slot = slots.find(s => s.id === b.slot_id);
      return slot && !slot.isDeleted;
    });
  }, [bookings, slots]);

  // Real-time listener for swap requests
  useEffect(() => {
    if (!profile?.uid) return;

    // Listen to swap_requests collection
    const q = query(collection(db, 'swap_requests'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const all: SwapRequest[] = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as SwapRequest));
      setSwapRequests(all);
      setLoadingRequests(false);
    }, (err) => {
      handleFirestoreError(err, OperationType.GET, 'swap_requests');
      setLoadingRequests(false);
    });

    return () => unsubscribe();
  }, [profile?.uid]);

  // Market requests: public, pending, matching canonical type, not mine
  const publicMarketRequests = useMemo(() => {
    return swapRequests.filter(r => {
      if (r.status !== 'pending') return false;
      if (r.mode !== 'public') return false;
      if (r.from_student_id === profile?.uid) return false;
      const peerCanonical = r.from_canonical_type || normalizeObserverType(r.from_observer_type);
      return peerCanonical === myCanonicalType;
    });
  }, [swapRequests, profile?.uid, myCanonicalType]);

  // Incoming to me: direct requests targeted to me, or public requests created by me that have offers
  const incomingRequestsOrOffers = useMemo(() => {
    const list: Array<{
      type: 'direct_request' | 'public_offer';
      request: SwapRequest;
      offer?: SwapOffer;
    }> = [];

    // Direct requests sent to me
    swapRequests.forEach(r => {
      if (r.status === 'pending' && r.mode === 'direct' && r.to_student_id === profile?.uid) {
        list.push({ type: 'direct_request', request: r });
      }
    });

    // Public offers on my own requests
    swapRequests.forEach(r => {
      if (r.from_student_id === profile?.uid && r.status === 'pending' && r.offers && r.offers.length > 0) {
        r.offers.forEach(o => {
          if (o.status === 'pending') {
            list.push({ type: 'public_offer', request: r, offer: o });
          }
        });
      }
    });

    return list;
  }, [swapRequests, profile?.uid]);

  // My own created requests (pending or with offers)
  const myRequests = useMemo(() => {
    return swapRequests.filter(r => r.from_student_id === profile?.uid && r.status === 'pending');
  }, [swapRequests, profile?.uid]);

  // Check if a specific booking already has a pending request
  const getExistingRequestForBooking = (bookingId: string) => {
    return myRequests.find(r => r.from_booking_id === bookingId && r.status === 'pending');
  };

  // Peer search by name (>= 2 words or >= 3 chars, same canonical category, max 3 results)
  useEffect(() => {
    const term = directSearchQuery.trim();
    if (term.length < 2) {
      setDirectFoundPeers([]);
      return;
    }

    const timer = setTimeout(async () => {
      setIsSearchingPeer(true);
      try {
        const usersSnap = await getDocs(query(collection(db, 'users'), where('status', '==', 'active')));
        const results: UserProfile[] = [];

        usersSnap.forEach(d => {
          const u = { uid: d.id, ...d.data() } as UserProfile;
          if (u.uid === profile?.uid) return;
          if (isSuperAdminUser(u) || u.role === 'admin') return;

          // Category Isolation
          const uCanon = normalizeObserverType(u.observer_type);
          if (uCanon !== myCanonicalType) return;

          const uName = (u.name || '').toLowerCase();
          const qParts = term.toLowerCase().split(/\s+/).filter(Boolean);

          // Name matching: all query tokens appear in user name, or swap_code matches
          const matchTokens = qParts.every(part => uName.includes(part));
          const matchCode = (u.swap_code || '').toLowerCase().includes(term.toLowerCase());

          if (matchTokens || matchCode) {
            results.push(u);
          }
        });

        // Limit to max 3 results to prevent scraping
        setDirectFoundPeers(results.slice(0, 3));
      } catch (err) {
        console.error('Peer search error:', err);
      } finally {
        setIsSearchingPeer(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [directSearchQuery, profile?.uid, myCanonicalType]);

  // Search by exact swap_code
  const handleSearchByCode = async () => {
    const code = directSearchCode.trim().toUpperCase();
    if (!code) return;
    setIsSearchingPeer(true);
    setActionError(null);
    try {
      const qUsers = query(collection(db, 'users'), where('swap_code', '==', code), where('status', '==', 'active'));
      const snap = await getDocs(qUsers);
      if (snap.empty) {
        // Also try matching fallback generated codes
        const allActive = await getDocs(query(collection(db, 'users'), where('status', '==', 'active')));
        let matched: UserProfile | null = null;
        allActive.forEach(d => {
          const u = { uid: d.id, ...d.data() } as UserProfile;
          if (generateSwapCode(u.uid) === code) {
            matched = u;
          }
        });

        if (matched) {
          const m = matched as UserProfile;
          if (m.uid === profile?.uid) {
            setActionError('هذا هو كود المبادلة الخاص بك!');
            return;
          }
          if (normalizeObserverType(m.observer_type) !== myCanonicalType) {
            setActionError('هذا الزميل ينتمي لفئة وظيفية مختلفة، لا يمكن التبادل إلا ضمن نفس الفئة.');
            return;
          }
          setSelectedPeer(m);
          setDirectFoundPeers([m]);
          return;
        }

        setActionError('لم يتم العثور على مراقب نشط بهذا الكود.');
        return;
      }

      const found = snap.docs[0].data() as UserProfile;
      found.uid = snap.docs[0].id;

      if (found.uid === profile?.uid) {
        setActionError('هذا هو كود المبادلة الخاص بك!');
        return;
      }

      if (normalizeObserverType(found.observer_type) !== myCanonicalType) {
        setActionError('هذا الزميل ينتمي لفئة وظيفية مختلفة، لا يمكن التبادل إلا ضمن نفس الفئة.');
        return;
      }

      setSelectedPeer(found);
      setDirectFoundPeers([found]);
    } catch (err) {
      console.error(err);
      setActionError('حدث خطأ أثناء البحث بالكود.');
    } finally {
      setIsSearchingPeer(false);
    }
  };

  // Copy own code
  const copyMyCode = () => {
    navigator.clipboard.writeText(mySwapCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  // Cancel an existing request
  const handleCancelRequest = async (requestId: string) => {
    if (!window.confirm('هل أنت متأكد من رغبتك في إلغاء طلب المبادلة؟ يمكنك طرح غيره في أي وقت دون أي خصم من رصيدك.')) {
      return;
    }
    setActionLoading(true);
    setActionError(null);
    try {
      await updateDoc(doc(db, 'swap_requests', requestId), {
        status: 'cancelled',
        updated_at: serverTimestamp(),
      });
      setActionSuccess('تم إلغاء طلب المبادلة بنجاح.');
      setTimeout(() => setActionSuccess(null), 3000);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `swap_requests/${requestId}`);
      setActionError('تعذر إلغاء الطلب.');
    } finally {
      setActionLoading(false);
    }
  };

  // Handle Create Swap Request
  const handleCreateRequest = async () => {
    if (!profile?.uid || !profile?.name) return;
    if (remainingSwaps <= 0) {
      setActionError('لقد استنفدت كامل رصيد المبادلات المتاح لك في هذه الدورة.');
      return;
    }

    if (!selectedBookingId) {
      setActionError('يرجى اختيار الفترة التي ترغب بالتنازل عنها.');
      return;
    }

    const booking = myActiveBookings.find(b => b.id === selectedBookingId);
    if (!booking) {
      setActionError('الفترة المحددة غير موجودة.');
      return;
    }

    const slot = slots.find(s => s.id === booking.slot_id);
    if (!slot) {
      setActionError('بيانات مادة الامتحان غير متوفرة.');
      return;
    }

    // Eligibility check
    const elig = isSlotEligibleForSwap(slot, globalSettings, serverNowMs - Date.now());
    if (!elig.eligible) {
      setActionError(elig.reason || 'هذه الفترة غير مؤهلة للمبادلة.');
      return;
    }

    // Duplicate check: if user already has an active request for this booking
    const existing = getExistingRequestForBooking(booking.id);
    if (existing) {
      const confirmReplace = window.confirm(
        'لديك طلب مبادلة معلق مسبقاً على هذه المادة! هل ترغب بإلغاء الطلب السابق وطرح هذا الطلب بدلاً منه؟'
      );
      if (!confirmReplace) return;
      // Cancel previous request first
      await updateDoc(doc(db, 'swap_requests', existing.id), {
        status: 'cancelled',
        updated_at: serverTimestamp(),
      });
    }

    if (swapMode === 'direct' && !selectedPeer) {
      setActionError('يرجى تحديد الزميل المراد إرسال المبادلة له عبر البحث بالاسم أو كود المبادلة.');
      return;
    }

    setActionLoading(true);
    setActionError(null);

    try {
      const newRequest: Omit<SwapRequest, 'id'> = {
        mode: swapMode,
        from_student_id: profile.uid,
        from_student_name: profile.name,
        from_observer_type: profile.observer_type,
        from_canonical_type: myCanonicalType,
        from_booking_id: booking.id,
        from_slot_id: slot.id,
        from_slot_name: slot.course_name,
        from_slot_date: slot.exam_date,
        from_slot_start: slot.start_time,
        from_slot_end: slot.end_time || '',
        from_slot_duration: Math.abs(Number(booking.booked_hours || 0)),
        status: 'pending',
        offers: [],
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      };

      if (swapMode === 'direct' && selectedPeer) {
        newRequest.to_student_id = selectedPeer.uid;
        newRequest.to_student_name = selectedPeer.name;
        newRequest.to_swap_code = selectedPeer.swap_code || generateSwapCode(selectedPeer.uid);
      }

      await addDoc(collection(db, 'swap_requests'), newRequest);

      setActionSuccess(
        swapMode === 'public'
          ? 'تم طرح الفترة بنجاح على الصفحة العامة للمبادلات!'
          : `تم إرسال طلب المبادلة بنجاح إلى الزميل ${selectedPeer?.name}!`
      );
      setSelectedBookingId('');
      setSelectedPeer(null);
      setDirectSearchQuery('');
      setDirectSearchCode('');
      setDirectFoundPeers([]);
      setActiveTab('my_requests');
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'swap_requests');
      setActionError('تعذر إنشاء طلب المبادلة.');
    } finally {
      setActionLoading(false);
    }
  };

  // Propose an offer on a public market request
  const handleProposeOffer = async () => {
    if (!profile?.uid || !profile?.name || !offeringRequest) return;
    if (remainingSwaps <= 0) {
      setActionError('لقد استنفدت كامل رصيد المبادلات المتاح لك في هذه الدورة.');
      return;
    }
    if (!offerBookingId) {
      setActionError('يرجى اختيار الفترة التي ترغب بتقديمها كبديل.');
      return;
    }

    const booking = myActiveBookings.find(b => b.id === offerBookingId);
    if (!booking) {
      setActionError('الفترة المحددة غير موجودة.');
      return;
    }

    const mySlot = slots.find(s => s.id === booking.slot_id);
    if (!mySlot) {
      setActionError('بيانات مادتك غير متوفرة.');
      return;
    }

    // Eligibility of my proposed slot
    const elig = isSlotEligibleForSwap(mySlot, globalSettings, serverNowMs - Date.now());
    if (!elig.eligible) {
      setActionError(`فترتك غير مؤهلة للمبادلة: ${elig.reason}`);
      return;
    }

    // Check time conflict: does offeringRequest's slot conflict with my other bookings?
    const targetTiming = {
      exam_date: offeringRequest.from_slot_date,
      start_time: offeringRequest.from_slot_start,
      end_time: offeringRequest.from_slot_end,
    };

    if (hasConflictWithUserBookings(targetTiming, bookings, slots, booking.id)) {
      setActionError('تنبيه: ميعاد المادة المعروضة يتعارض زمنياً مع إحدى فتراتك الأخرى المحجوزة.');
      return;
    }

    setActionLoading(true);
    setActionError(null);

    try {
      const offerId = `off_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const newOffer: SwapOffer = {
        id: offerId,
        offered_by_id: profile.uid,
        offered_by_name: profile.name,
        offered_booking_id: booking.id,
        offered_slot_id: mySlot.id,
        offered_slot_name: mySlot.course_name,
        offered_slot_date: mySlot.exam_date,
        offered_slot_start: mySlot.start_time,
        offered_slot_end: mySlot.end_time || '',
        offered_slot_duration: Math.abs(Number(booking.booked_hours || 0)),
        created_at: new Date().toISOString(),
        status: 'pending',
      };

      const updatedOffers = [...(offeringRequest.offers || []), newOffer];
      await updateDoc(doc(db, 'swap_requests', offeringRequest.id), {
        offers: updatedOffers,
        updated_at: serverTimestamp(),
      });

      setActionSuccess('تم تقديم عرض المبادلة بنجاح! بانتظار موافقة الزميل.');
      setOfferingRequest(null);
      setOfferBookingId('');
      setTimeout(() => setActionSuccess(null), 4000);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `swap_requests/${offeringRequest.id}`);
      setActionError('تعذر إرسال عرض المبادلة.');
    } finally {
      setActionLoading(false);
    }
  };

  // Reject an offer
  const handleRejectOffer = async (request: SwapRequest, offerId: string) => {
    setActionLoading(true);
    setActionError(null);
    try {
      const updatedOffers = (request.offers || []).map(o =>
        o.id === offerId ? { ...o, status: 'rejected' as const } : o
      );
      await updateDoc(doc(db, 'swap_requests', request.id), {
        offers: updatedOffers,
        updated_at: serverTimestamp(),
      });
      setActionSuccess('تم رفض العرض.');
      setTimeout(() => setActionSuccess(null), 3000);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `swap_requests/${request.id}`);
      setActionError('تعذر تحديث العرض.');
    } finally {
      setActionLoading(false);
    }
  };

  // Accept offer or direct request -> calls executeAtomicSwap!
  const handleAcceptSwap = async (item: {
    type: 'direct_request' | 'public_offer';
    request: SwapRequest;
    offer?: SwapOffer;
  }) => {
    if (!profile?.uid || !profile?.name) return;

    if (!window.confirm('هل أنت متأكد من قبول المبادلة وتنفيذها فوراً؟ سيتم نقل الفترتين بينكما وخصم مبادلة واحدة من رصيدك.')) {
      return;
    }

    setActionLoading(true);
    setActionError(null);

    try {
      let userA: { uid: string; name: string; observer_type?: any; swaps_used?: number };
      let userB: { uid: string; name: string; observer_type?: any; swaps_used?: number };
      let bookingA: Booking;
      let bookingB: Booking;
      let slotA: ExamSlot;
      let slotB: ExamSlot;
      let offerId: string | undefined;

      if (item.type === 'direct_request') {
        // Direct request: Creator is from_student (User A), acceptor is current user (User B)
        // Creator booked from_booking_id. Current user needs to swap an eligible booking.
        // Wait, for direct requests: did user A propose a specific booking of user B, or direct request to user B?
        // Let's check: if it's direct to user B, user B must choose which booking to swap back, or user A's direct request already had an agreement.
        // Let's provide a quick booking selection for direct request if needed, or if user B has only 1 slot or picks one.
      }

      // If it's a public offer on my request:
      // Current user is User A (requester). Offer sender is User B.
      if (item.type === 'public_offer' && item.offer) {
        offerId = item.offer.id;

        // Fetch fresh snapshots or find in state
        const bA = bookings.find(b => b.id === item.request.from_booking_id);
        if (!bA) throw new Error('حجزك المطلوب لم يعد متوفراً');
        bookingA = bA;

        const sA = slots.find(s => s.id === item.request.from_slot_id);
        if (!sA) throw new Error('مادة حجزك لم تعد موجودة');
        slotA = sA;

        const bB = bookings.find(b => b.id === item.offer!.offered_booking_id);
        // Note: booking B is User B's booking. We might not have it in my own bookings array, so fetch from DB:
        const userBSnap = await getDocs(query(collection(db, 'users'), where('__name__', '==', item.offer.offered_by_id)));
        if (userBSnap.empty) throw new Error('بيانات الزميل مقدم العرض غير متوفرة');
        const userBData = { uid: userBSnap.docs[0].id, ...userBSnap.docs[0].data() } as UserProfile;

        const bookingBSnap = await getDocs(query(collection(db, 'bookings'), where('__name__', '==', item.offer.offered_booking_id)));
        if (bookingBSnap.empty) throw new Error('حجز الزميل لم يعد متوفراً');
        bookingB = { id: bookingBSnap.docs[0].id, ...bookingBSnap.docs[0].data() } as Booking;

        const sB = slots.find(s => s.id === item.offer.offered_slot_id);
        if (!sB) throw new Error('مادة الزميل غير متوفرة');
        slotB = sB;

        userA = {
          uid: profile.uid,
          name: profile.name,
          observer_type: profile.observer_type,
          swaps_used: profile.swaps_used || 0,
        };

        userB = {
          uid: userBData.uid,
          name: userBData.name,
          observer_type: userBData.observer_type,
          swaps_used: userBData.swaps_used || 0,
        };

        await executeAtomicSwap({
          swapRequestId: item.request.id,
          offerId,
          actor: {
            uid: profile.uid,
            name: profile.name,
            role: profile.role || 'observer',
            email: profile.email || '',
          },
          userA,
          userB,
          bookingA,
          bookingB,
          slotA,
          slotB,
          settings: globalSettings,
        });

        setActionSuccess('تهانينا! تمت مبادلة الفترة بنجاح وتحديث جداولكما فوراً.');
        setTimeout(() => setActionSuccess(null), 5000);
      } else if (item.type === 'direct_request') {
        // Direct request: User A sent directly to Current User (User B).
        // Check if there is an accepted booking to give back, or prompt user to pick their booking:
        setOfferingRequest(item.request);
        return;
      }
    } catch (err: any) {
      console.error('Swap execution error:', err);
      setActionError(err.message || 'فشلت عملية المبادلة. تأكد من توفر الشروط والرصيد.');
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
      {/* Header Banner with Live Quota */}
      <div className="p-5 md:p-6 bg-gradient-to-l from-indigo-900 to-indigo-800 text-white">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-white/10 rounded-2xl backdrop-blur-xs">
              <ArrowLeftRight size={24} className="text-indigo-200" />
            </div>
            <div>
              <h3 className="text-lg md:text-xl font-bold flex items-center gap-2">
                <span>نظام مبادلة فترات المراقبة الذاتي</span>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                  فوري وآمن
                </span>
              </h3>
              <p className="text-xs md:text-sm text-indigo-200 mt-0.5">
                تبادل الفترات مع زملائك من نفس الفئة الوظيفية ({formatObserverTypeWithRank(profile?.observer_type, profile?.observer_rank)})
              </p>
            </div>
          </div>

          {/* Quota & Swap Code Box */}
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 bg-white/10 p-2.5 sm:p-3 rounded-2xl backdrop-blur-xs border border-white/10">
            <div className="text-right pl-3 border-l border-white/20">
              <div className="text-[10px] text-indigo-200 font-semibold">رصيد المبادلات المتبقي</div>
              <div className="text-base sm:text-lg font-black flex items-center gap-1.5">
                <span className={remainingSwaps > 0 ? 'text-emerald-300' : 'text-rose-300'}>
                  {remainingSwaps}
                </span>
                <span className="text-xs text-indigo-200 font-normal">من أصل {maxSwaps}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 bg-indigo-950/40 px-3 py-1.5 rounded-xl border border-white/10">
              <div className="text-right">
                <div className="text-[9px] text-indigo-300">كود المبادلة الخاص بك</div>
                <div className="font-mono text-xs sm:text-sm font-bold text-amber-300 tracking-wider">
                  {mySwapCode}
                </div>
              </div>
              <button
                type="button"
                onClick={copyMyCode}
                title="نسخ كود المبادلة"
                className="p-1.5 hover:bg-white/10 rounded-lg transition-colors text-indigo-200"
              >
                {copiedCode ? <Check size={16} className="text-emerald-300" /> : <Copy size={16} />}
              </button>
            </div>
          </div>
        </div>

        {/* Live Quota Warning if 0 */}
        {remainingSwaps <= 0 && (
          <div className="mt-3 bg-rose-500/20 border border-rose-400/30 rounded-xl px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle size={15} className="shrink-0 text-rose-300" />
            <span>لقد استهلكت كامل رصيدك المسموح به لهذه الدورة ({maxSwaps} مبادلات). لا يمكنك إنشاء أو قبول مبادلات جديدة.</span>
          </div>
        )}
      </div>

      {/* Tabs Navigation */}
      <div className="border-b border-slate-100 bg-slate-50/50 px-4 md:px-6 flex gap-2 overflow-x-auto py-2">
        <button
          type="button"
          onClick={() => setActiveTab('market')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2 shrink-0 ${
            activeTab === 'market'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-200/60'
          }`}
        >
          <Globe size={16} />
          <span>سوق المبادلات العام</span>
          {publicMarketRequests.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white text-indigo-600 font-extrabold">
              {publicMarketRequests.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('incoming')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2 shrink-0 ${
            activeTab === 'incoming'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-200/60'
          }`}
        >
          <UserCheck size={16} />
          <span>العروض والطلبات الواردة</span>
          {incomingRequestsOrOffers.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-rose-500 text-white font-extrabold animate-pulse">
              {incomingRequestsOrOffers.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('create')}
          disabled={remainingSwaps <= 0}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2 shrink-0 ${
            activeTab === 'create'
              ? 'bg-indigo-600 text-white shadow-sm'
              : remainingSwaps <= 0
              ? 'opacity-40 cursor-not-allowed text-slate-400'
              : 'text-slate-600 hover:bg-slate-200/60'
          }`}
        >
          <Send size={16} />
          <span>طرح فترة للمبادلة</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('my_requests')}
          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2 shrink-0 ${
            activeTab === 'my_requests'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-200/60'
          }`}
        >
          <Layers size={16} />
          <span>طلباتي المعلّقة ({myRequests.length})</span>
        </button>
      </div>

      {/* Action Messages */}
      {actionError && (
        <div className="m-4 md:m-6 bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-2xl flex items-center justify-between text-xs sm:text-sm">
          <div className="flex items-center gap-2">
            <AlertCircle size={18} className="shrink-0 text-rose-600" />
            <span>{actionError}</span>
          </div>
          <button onClick={() => setActionError(null)} className="text-rose-500 hover:text-rose-700">✕</button>
        </div>
      )}

      {actionSuccess && (
        <div className="m-4 md:m-6 bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-2xl flex items-center justify-between text-xs sm:text-sm">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={18} className="shrink-0 text-emerald-600" />
            <span>{actionSuccess}</span>
          </div>
          <button onClick={() => setActionSuccess(null)} className="text-emerald-500 hover:text-emerald-700">✕</button>
        </div>
      )}

      {/* TAB 1: Public Market */}
      {activeTab === 'market' && (
        <div className="p-4 md:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <span>الفترات المعروضة من الزملاء في السوق العام</span>
              <span className="text-xs text-slate-500 font-normal">
                (معزولة تلقائياً لفئة: {formatObserverTypeWithRank(profile?.observer_type, profile?.observer_rank)})
              </span>
            </h4>
          </div>

          {loadingRequests ? (
            <div className="py-12 text-center text-slate-400 text-sm flex items-center justify-center gap-2">
              <RefreshCw size={16} className="animate-spin" />
              <span>جاري تحميل الفترات المتاحة...</span>
            </div>
          ) : publicMarketRequests.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm bg-slate-50 rounded-2xl border border-dashed border-slate-200">
              لا توجد فترات معروضة حالياً من زملائك في السوق العام. يمكنك طرح إحدى فتراتك ليراها الزملاء.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {publicMarketRequests.map(req => {
                const isMyOfferPending = (req.offers || []).some(
                  o => o.offered_by_id === profile?.uid && o.status === 'pending'
                );

                return (
                  <div
                    key={req.id}
                    className="p-4 rounded-2xl border border-slate-200 hover:border-indigo-300 transition-all bg-white shadow-xs space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-400 font-medium">الزميل العارض:</span>
                        <div className="font-bold text-slate-900 text-sm truncate">{req.from_student_name}</div>
                      </div>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-bold border border-indigo-100">
                        سوق عام
                      </span>
                    </div>

                    <div className="p-3 bg-slate-50 rounded-xl space-y-1 text-xs">
                      <div className="font-bold text-indigo-950 truncate">{req.from_slot_name}</div>
                      <div className="flex items-center gap-3 text-slate-600">
                        <span>{req.from_slot_date}</span>
                        <span>•</span>
                        <span>{req.from_slot_start} ({req.from_slot_duration} ساعة)</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[11px] text-slate-400">
                        العروض المقدمة: {(req.offers || []).filter(o => o.status === 'pending').length}
                      </span>

                      {isMyOfferPending ? (
                        <span className="text-xs text-amber-600 font-bold bg-amber-50 px-3 py-1.5 rounded-xl border border-amber-200">
                          قمت بتقديم عرض (بانتظار الرد)
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={remainingSwaps <= 0 || actionLoading}
                          onClick={() => {
                            setOfferingRequest(req);
                            setOfferBookingId('');
                            setActionError(null);
                          }}
                          className="px-4 py-1.5 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all shadow-xs disabled:opacity-40"
                        >
                          تقديم عرض مبادلة
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Incoming Requests and Offers */}
      {activeTab === 'incoming' && (
        <div className="p-4 md:p-6 space-y-4">
          <h4 className="text-sm font-bold text-slate-800">
            العروض والطلبات الواردة إليك
          </h4>

          {incomingRequestsOrOffers.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm bg-slate-50 rounded-2xl border border-dashed border-slate-200">
              لا توجد طلبات مباشرة أو عروض جديدة واردة إليك حالياً.
            </div>
          ) : (
            <div className="space-y-3">
              {incomingRequestsOrOffers.map((item, idx) => {
                if (item.type === 'public_offer' && item.offer) {
                  return (
                    <div
                      key={item.offer.id || idx}
                      className="p-4 rounded-2xl border-2 border-indigo-100 bg-indigo-50/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-bold text-indigo-700 bg-indigo-100 px-2.5 py-0.5 rounded-full">
                            عرض مبادلة وارد
                          </span>
                          <span className="text-xs font-bold text-slate-900">
                            من الزميل: {item.offer.offered_by_name}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">
                          يعرض عليك فترته: <strong className="text-slate-900">{item.offer.offered_slot_name}</strong> في تاريخ{' '}
                          {item.offer.offered_slot_date} ({item.offer.offered_slot_start})
                        </p>
                        <p className="text-[11px] text-slate-500">
                          مقابل فترتك: <strong className="text-indigo-900">{item.request.from_slot_name}</strong> ({item.request.from_slot_date})
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={actionLoading || remainingSwaps <= 0}
                          onClick={() => handleAcceptSwap(item)}
                          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5"
                        >
                          <CheckCircle2 size={15} />
                          <span>قبول وتنفيذ التبديل</span>
                        </button>
                        <button
                          type="button"
                          disabled={actionLoading}
                          onClick={() => handleRejectOffer(item.request, item.offer!.id)}
                          className="px-3 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-all"
                        >
                          رفض
                        </button>
                      </div>
                    </div>
                  );
                }

                if (item.type === 'direct_request') {
                  return (
                    <div
                      key={item.request.id || idx}
                      className="p-4 rounded-2xl border-2 border-amber-200 bg-amber-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-bold text-amber-800 bg-amber-100 px-2.5 py-0.5 rounded-full">
                            طلب مباشر موجه إليك
                          </span>
                          <span className="text-xs font-bold text-slate-900">
                            من الزميل: {item.request.from_student_name}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700">
                          يطلب التبادل معك على فترته: <strong className="text-slate-900">{item.request.from_slot_name}</strong> في تاريخ{' '}
                          {item.request.from_slot_date} ({item.request.from_slot_start}).
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={actionLoading || remainingSwaps <= 0}
                          onClick={() => {
                            setOfferingRequest(item.request);
                            setOfferBookingId('');
                            setActionError(null);
                          }}
                          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs"
                        >
                          اختيار فترة والرد بالتبادل
                        </button>
                        <button
                          type="button"
                          disabled={actionLoading}
                          onClick={() => handleCancelRequest(item.request.id)}
                          className="px-3 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-all"
                        >
                          رفض
                        </button>
                      </div>
                    </div>
                  );
                }

                return null;
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Create Swap Request */}
      {activeTab === 'create' && (
        <div className="p-4 md:p-6 space-y-5">
          <div className="max-w-2xl space-y-4">
            <h4 className="text-sm font-bold text-slate-800">
              طرح فترة للمبادلة من جدول مراقباتك
            </h4>

            {/* Select Booking */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                اختر الفترة التي ترغب بالتنازل عنها واستبدالها:
              </label>
              <select
                value={selectedBookingId}
                onChange={(e) => {
                  setSelectedBookingId(e.target.value);
                  setActionError(null);
                }}
                className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              >
                <option value="">-- اضغط للاختيار من فتراتك المؤهلة --</option>
                {myActiveBookings.map((b) => {
                  const slot = slots.find(s => s.id === b.slot_id);
                  if (!slot) return null;
                  const elig = isSlotEligibleForSwap(slot, globalSettings, serverNowMs - Date.now());
                  return (
                    <option
                      key={b.id}
                      value={b.id}
                      disabled={!elig.eligible}
                    >
                      {b.course_name} ({b.exam_date} - {slot.start_time}) {elig.eligible ? '' : `[غير مؤهل: ${elig.reason}]`}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Mode selection */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                طريقة التوزيع:
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setSwapMode('public')}
                  className={`p-3.5 rounded-2xl border text-right transition-all flex items-start gap-3 ${
                    swapMode === 'public'
                      ? 'border-indigo-600 bg-indigo-50/50 text-indigo-950 ring-2 ring-indigo-500/20'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <Globe size={20} className={swapMode === 'public' ? 'text-indigo-600 shrink-0 mt-0.5' : 'text-slate-400 shrink-0 mt-0.5'} />
                  <div>
                    <div className="text-xs font-bold">طرح على الصفحة العامة (Marketplace)</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">تظهر لجميع الزملاء من نفس الفئة لتقديم عروضهم</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setSwapMode('direct')}
                  className={`p-3.5 rounded-2xl border text-right transition-all flex items-start gap-3 ${
                    swapMode === 'direct'
                      ? 'border-indigo-600 bg-indigo-50/50 text-indigo-950 ring-2 ring-indigo-500/20'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <Send size={20} className={swapMode === 'direct' ? 'text-indigo-600 shrink-0 mt-0.5' : 'text-slate-400 shrink-0 mt-0.5'} />
                  <div>
                    <div className="text-xs font-bold">إرسال مباشر لشخص محدد</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">بالاسم أو كود المبادلة الخاص به مباشرة</div>
                  </div>
                </button>
              </div>
            </div>

            {/* Direct target selection */}
            {swapMode === 'direct' && (
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div className="text-xs font-bold text-slate-800">تحديد الزميل المستلم:</div>

                {/* Search by swap_code */}
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={directSearchCode}
                    onChange={(e) => setDirectSearchCode(e.target.value)}
                    placeholder="أدخل كود المبادلة (مثل: SW-ABC12)"
                    className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 uppercase focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={handleSearchByCode}
                    disabled={isSearchingPeer}
                    className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 shrink-0"
                  >
                    تحقق بالكود
                  </button>
                </div>

                <div className="relative">
                  <div className="flex items-center gap-2 text-[11px] text-slate-400 font-medium mb-1">
                    <span>أو ابحث باسم الزميل (كلمتين على الأقل):</span>
                  </div>
                  <input
                    type="text"
                    value={directSearchQuery}
                    onChange={(e) => {
                      setDirectSearchQuery(e.target.value);
                      setSelectedPeer(null);
                    }}
                    placeholder="اكتب اسم الزميل..."
                    className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                {/* Peer search results */}
                {isSearchingPeer && (
                  <div className="text-xs text-slate-400 flex items-center gap-2">
                    <RefreshCw size={14} className="animate-spin" />
                    <span>جاري البحث...</span>
                  </div>
                )}

                {directFoundPeers.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[10px] text-slate-400 font-semibold">اختر الزميل من النتائج (بحد أقصى 3 نتائج):</span>
                    {directFoundPeers.map(peer => (
                      <button
                        key={peer.uid}
                        type="button"
                        onClick={() => setSelectedPeer(peer)}
                        className={`w-full p-2.5 rounded-xl border text-right text-xs transition-all flex items-center justify-between ${
                          selectedPeer?.uid === peer.uid
                            ? 'bg-indigo-100/70 border-indigo-400 font-bold text-indigo-950'
                            : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-800'
                        }`}
                      >
                        <div>
                          <div>{peer.name}</div>
                          <div className="text-[10px] text-slate-400">{formatObserverTypeWithRank(peer.observer_type, peer.observer_rank)}</div>
                        </div>
                        <span className="font-mono text-[11px] text-indigo-600 font-bold">
                          {peer.swap_code || generateSwapCode(peer.uid)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {selectedPeer && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-center justify-between">
                    <div>
                      <span>تم تحديد: <strong>{selectedPeer.name}</strong></span>
                      <span className="mr-2 text-[11px] font-mono font-bold text-emerald-700">
                        ({selectedPeer.swap_code || generateSwapCode(selectedPeer.uid)})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedPeer(null)}
                      className="text-emerald-700 hover:text-emerald-950 font-bold"
                    >
                      إلغاء
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Submit Button */}
            <div className="pt-2">
              <button
                type="button"
                disabled={actionLoading || !selectedBookingId || (swapMode === 'direct' && !selectedPeer)}
                onClick={handleCreateRequest}
                className="w-full sm:w-auto px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-bold transition-all shadow-md shadow-indigo-200 disabled:opacity-40"
              >
                {actionLoading ? 'جاري المعالجة...' : 'تأكيد ونشر طلب المبادلة'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: My Requests */}
      {activeTab === 'my_requests' && (
        <div className="p-4 md:p-6 space-y-4">
          <h4 className="text-sm font-bold text-slate-800">
            طلبات المبادلة المعلقة الخاصة بك
          </h4>

          {myRequests.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm bg-slate-50 rounded-2xl border border-dashed border-slate-200">
              لا توجد لديك طلبات مبادلة معلقة حالياً.
            </div>
          ) : (
            <div className="space-y-3">
              {myRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-4 rounded-2xl border border-slate-200 bg-white shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        req.mode === 'public'
                          ? 'bg-indigo-50 text-indigo-700 border border-indigo-100'
                          : 'bg-amber-50 text-amber-700 border border-amber-100'
                      }`}>
                        {req.mode === 'public' ? 'طرح عام' : `مباشر إلى: ${req.to_student_name}`}
                      </span>
                      <span className="text-xs font-bold text-slate-900">{req.from_slot_name}</span>
                    </div>
                    <div className="text-xs text-slate-500">
                      التاريخ: {req.from_slot_date} | البدء: {req.from_slot_start} ({req.from_slot_duration} ساعة)
                    </div>
                    <div className="text-[11px] text-slate-400">
                      عدد العروض الواردة: {(req.offers || []).filter(o => o.status === 'pending').length}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={actionLoading}
                      onClick={() => handleCancelRequest(req.id)}
                      className="px-3.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-bold transition-all border border-rose-200 flex items-center gap-1.5"
                    >
                      <Trash2 size={14} />
                      <span>إلغاء الطلب (دون خصم)</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Offer Modal: Propose a counter-slot */}
      {offeringRequest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-lg w-full p-5 md:p-6 shadow-2xl space-y-4 text-right">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h3 className="font-bold text-base text-slate-900">
                تقديم عرض مبادلة
              </h3>
              <button
                type="button"
                onClick={() => setOfferingRequest(null)}
                className="text-slate-400 hover:text-slate-600 text-lg"
              >
                ✕
              </button>
            </div>

            <div className="p-3.5 bg-indigo-50/60 rounded-2xl border border-indigo-100 text-xs space-y-1">
              <span className="text-[10px] text-indigo-500 font-bold">الفترة المطلوبة:</span>
              <div className="font-bold text-slate-900 text-sm">{offeringRequest.from_slot_name}</div>
              <div className="text-slate-600">
                المراقب: {offeringRequest.from_student_name} | {offeringRequest.from_slot_date} ({offeringRequest.from_slot_start})
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                اختر الفترة المقابلة من جدولك لتقديمها للزميل:
              </label>
              <select
                value={offerBookingId}
                onChange={(e) => setOfferBookingId(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="">-- اضغط لاختيار فترتك البديلة --</option>
                {myActiveBookings.map((b) => {
                  const s = slots.find(slot => slot.id === b.slot_id);
                  if (!s) return null;
                  const elig = isSlotEligibleForSwap(s, globalSettings, serverNowMs - Date.now());
                  return (
                    <option key={b.id} value={b.id} disabled={!elig.eligible}>
                      {b.course_name} ({b.exam_date} - {s.start_time}) {elig.eligible ? '' : `[غير مؤهل: ${elig.reason}]`}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOfferingRequest(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={actionLoading || !offerBookingId}
                onClick={handleProposeOffer}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-indigo-200 disabled:opacity-40"
              >
                {actionLoading ? 'جاري الإرسال...' : 'تأكيد إرسال العرض'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
