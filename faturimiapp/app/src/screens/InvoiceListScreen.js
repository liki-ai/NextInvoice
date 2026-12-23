import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, FlatList, Keyboard, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useApp } from '../context/AppContext';
import { useTranslation } from '../i18n/I18nContext';
import { colors, radius, spacing, typography } from '../theme';
import { formatAmountShort, formatMoney } from '../utils/money';
import { buildInvoiceListHtml, formatStatementFileDate } from '../pdf/invoiceTemplate';
import { shareInvoiceListPdf, shareInvoicePdf } from '../pdf/generateInvoicePdf';
import { localizeCompanyProfile } from '../storage/companySamples';
import SwipeableRow, { useLockRowPress } from '../components/SwipeableRow';
import PdfPreviewModal from '../components/PdfPreviewModal';
import PaymentModal from '../components/PaymentModal';
import SentButton from '../components/SentButton';
import { daysOverdue, documentTotals, isInvoiceSent, isOverdue, parseLooseDate, paymentStatus, pdfClient, pdfCompany, remainingOf, togglePaid, visiblePaymentStatus } from '../utils/document';
import { fullPaymentPayload } from '../utils/invoiceBalance';
import { isInvoicer } from '../utils/roles';
import { clientInvoiceSummary, invoiceClientGroups, isOwed, matchClientGroups } from '../utils/clientInvoices';

// Newest first by invoice date, not in the server's order: the server puts the last saved invoice on top,
// so an old invoice that reaches the account later would sit above this month's.
function invoiceTime(inv) {
  return parseLooseDate(inv.date)?.getTime() || Date.parse(inv.createdAt || '') || 0;
}

function sortNewestFirst(invoices) {
  return [...(invoices || [])].sort(
    (a, b) =>
      invoiceTime(b) - invoiceTime(a) ||
      String(b.number || '').localeCompare(String(a.number || ''), undefined, { numeric: true })
  );
}

// Without onToggle the chip only tells the status: the person does not record payments.
function PaidChip({ status, late, paidAmount, remaining, t, loading, onToggle }) {
  const { lock } = useLockRowPress();
  const visible = status === 'draft' ? 'unpaid' : status;
  const isPartial = visible === 'partial';
  const isPaid = visible === 'paid';
  const isCancelled = visible === 'cancelled';
  const label = isPaid
    ? t('invoiceDetail.statusPaid')
    : isPartial
      ? `${t('invoiceDetail.statusPaid')} ${formatAmountShort(paidAmount)} (-${formatAmountShort(remaining)})`
      : isCancelled
        ? t('docs.statusCancelled')
        : t('invoiceDetail.statusUnpaid');
  const iconName = isPaid ? 'checkmark-circle' : isPartial ? 'pie-chart' : isCancelled ? null : 'ellipse-outline';
  const iconColor = isPaid ? colors.success : isPartial ? '#8A5A00' : '#fff';
  const spinnerColor = isPaid || isPartial ? iconColor : '#fff';

  return (
    <View style={{ alignItems: 'flex-end' }}>
      <Pressable
        onPress={() => {
          if (loading || isCancelled || !onToggle) return;
          lock();
          onToggle();
        }}
        disabled={loading || isCancelled || !onToggle}
        hitSlop={8}
        accessibilityHint={!onToggle ? undefined : isPaid ? t('invoiceDetail.statusUnpaid') : t('invoiceList.tapToMarkPaid')}
        style={[
          styles.statusChip,
          isPaid
            ? styles.statusPaid
            : isPartial
              ? styles.statusPartial
              : isCancelled
                ? styles.statusCancelled
                : styles.statusUnpaid,
        ]}
      >
        {loading ? (
          <ActivityIndicator size="small" color={spinnerColor} />
        ) : (
          <>
            {iconName ? <Ionicons name={iconName} size={15} color={iconColor} /> : null}
            <Text
              style={
                isPaid
                  ? styles.statusPaidText
                  : isPartial
                    ? styles.statusPartialText
                    : isCancelled
                      ? styles.statusMutedText
                      : styles.statusUnpaidText
              }
            >
              {label}
            </Text>
          </>
        )}
      </Pressable>
      {late > 0 ? <Text style={styles.overdue}>{t('docs.overdueDays', { days: late })}</Text> : null}
    </View>
  );
}

function StatusCluster({ sent, sending, paying, onSend, status, late, paidAmount, remaining, t, onToggle }) {
  const { lock } = useLockRowPress();
  return (
    <View style={styles.statusCluster}>
      <SentButton
        sent={sent}
        loading={sending}
        sentLabel={t('docs.sent')}
        notSentLabel={t('docs.notSent')}
        onPress={() => {
          lock();
          onSend();
        }}
      />
      <PaidChip
        status={status}
        late={late}
        paidAmount={paidAmount}
        remaining={remaining}
        t={t}
        loading={paying}
        onToggle={onToggle}
      />
    </View>
  );
}

function HighlightPulse({ active, children }) {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!active) {
      pulse.setValue(0);
      return undefined;
    }
    const anim = Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 220, useNativeDriver: false }),
      Animated.timing(pulse, { toValue: 0.4, duration: 220, useNativeDriver: false }),
      Animated.timing(pulse, { toValue: 1, duration: 220, useNativeDriver: false }),
      Animated.timing(pulse, { toValue: 0, duration: 420, useNativeDriver: false }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [active, pulse]);
  const backgroundColor = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(44,110,127,0)', 'rgba(44,110,127,0.22)'],
  });
  const borderColor = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(44,110,127,0)', 'rgba(44,110,127,0.7)'],
  });
  return (
    <View>
      {children}
      {active ? (
        <Animated.View pointerEvents="none" style={[styles.highlightOverlay, { backgroundColor, borderColor }]} />
      ) : null}
    </View>
  );
}

function sendCopy(filter, t) {
  if (filter === 'paid') {
    return { kind: 'paid', cta: t('invoiceList.sendPaid'), title: t('invoiceList.sendPaidTitle') };
  }
  if (filter === 'unpaid') {
    return { kind: 'unpaid', cta: t('invoiceList.sendUnpaid'), title: t('invoiceList.sendUnpaidTitle') };
  }
  return { kind: 'all', cta: t('invoiceList.sendList'), title: t('invoiceList.sendAllTitle') };
}

// The PDF labels of a list; a list for one client also shows what was paid and what is left.
function listPdfLabels(t, title) {
  return {
    ...t('pdf'),
    listTitle: title,
    statusPaid: t('invoiceDetail.statusPaid'),
    statusUnpaid: t('invoiceDetail.statusUnpaid'),
    statusPartial: t('docs.statusPartial'),
    statusCancelled: t('docs.statusCancelled'),
    statusLabel: t('obligations.status'),
    invoicedLabel: t('invoiceList.summaryInvoiced'),
    paidLabel: t('invoiceList.summaryPaid'),
    remainingLabel: t('invoiceList.summaryRemaining'),
  };
}

export default function InvoiceListScreen({ navigation, route }) {
  const { invoices, clients, companyProfile, usage, deleteInvoice, addInvoicePayment, voidInvoicePayment, updateInvoice, issueInvoice, numberToIssue, token, role, flushQueue } = useApp();
  const { t } = useTranslation();
  const invoicer = isInvoicer(role);
  const listRef = useRef(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [previewVisible, setPreviewVisible] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [payId, setPayId] = useState(null);
  const [sendingId, setSendingId] = useState(null);
  const [payingId, setPayingId] = useState(null);
  const [pulseId, setPulseId] = useState(null);
  const [query, setQuery] = useState('');
  const [clientKey, setClientKey] = useState(null);
  const [clientTab, setClientTab] = useState('unpaid');
  const currency = companyProfile.currency || 'EUR';
  const limitReached = usage?.plan === 'free' && usage.limit != null && !usage.canCreate;
  const clientGroups = useMemo(() => invoiceClientGroups(invoices, clients), [invoices, clients]);
  const sortedInvoices = useMemo(() => sortNewestFirst(invoices), [invoices]);
  const client = clientKey ? clientGroups.find((group) => group.key === clientKey) : null;
  const suggestions = useMemo(() => (client ? [] : matchClientGroups(clientGroups, query)), [client, clientGroups, query]);
  // A list for one client holds what the chosen tab shows: what is still owed, or everything.
  const send = client
    ? {
        kind: clientTab === 'unpaid' ? 'unpaid' : 'all',
        cta: t('invoiceList.sendList'),
        title: clientTab === 'unpaid' ? t('invoiceList.sendUnpaidTitle') : t('invoiceList.sendAllTitle'),
      }
    : sendCopy(statusFilter, t);

  useEffect(() => {
    const id = route?.params?.highlightId;
    if (!id) return undefined;
    setStatusFilter('all');
    setClientKey(null);
    setQuery('');
    setPulseId(id);
    const timer = setTimeout(() => {
      setPulseId(null);
      navigation.setParams({ highlightId: undefined });
    }, 1600);
    return () => clearTimeout(timer);
  }, [route?.params?.highlightId, navigation]);

  const filtered = useMemo(() => {
    if (client) return clientTab === 'unpaid' ? client.invoices.filter(isOwed) : client.invoices;
    // Typing finds invoices by number as well as by client.
    const q = query.trim().toLowerCase();
    const list = q
      ? sortedInvoices.filter((inv) => `${inv.number || ''} ${inv.client?.fullName || ''}`.toLowerCase().includes(q))
      : sortedInvoices;
    if (statusFilter === 'all') return list;
    if (statusFilter === 'paid') return list.filter((inv) => paymentStatus(inv) === 'paid');
    if (statusFilter === 'overdue') return list.filter((inv) => isOverdue(inv));
    return list.filter(isOwed);
  }, [sortedInvoices, statusFilter, client, clientTab, query]);
  const clientSummary = useMemo(() => (client ? clientInvoiceSummary(filtered) : null), [client, filtered]);

  useEffect(() => {
    if (!pulseId) return;
    // A new invoice dated in the past sits further down the list, not at the top.
    const index = filtered.findIndex((inv) => inv.id === pulseId);
    requestAnimationFrame(() => {
      if (index > 0) listRef.current?.scrollToIndex({ index, viewPosition: 0.3, animated: true });
      else listRef.current?.scrollToOffset({ offset: 0, animated: true });
    });
  }, [pulseId]);

  const pickClient = (group) => {
    Keyboard.dismiss();
    setClientKey(group.key);
    setClientTab('unpaid');
    setQuery('');
  };

  const unpaidInvoiceTotal = invoices
    .filter((inv) => paymentStatus(inv) !== 'paid' && paymentStatus(inv) !== 'cancelled' && paymentStatus(inv) !== 'draft')
    .reduce((sum, inv) => sum + remainingOf(inv), 0);
  const paidInvoiceTotal = invoices
    .filter((inv) => paymentStatus(inv) === 'paid')
    .reduce((sum, inv) => sum + (Number(inv.total) || 0), 0);

  const previewHtml = useMemo(() => {
    if (!previewVisible || !filtered.length) return '';
    return buildInvoiceListHtml({
      company: localizeCompanyProfile(companyProfile, t),
      invoices: filtered,
      issuedDate: formatStatementFileDate(new Date()),
      client: client?.client,
      pdfLabels: listPdfLabels(t, send.title),
    });
  }, [previewVisible, filtered, companyProfile, t, send.title, client]);

  const onShareInvoice = async (item) => {
    if (visiblePaymentStatus(item) === 'cancelled') return;
    setSendingId(item.id);
    try {
      const issuing = item.lifecycle === 'draft';
      if (issuing) await issueInvoice(item.id);
      await shareInvoicePdf({
        company: pdfCompany(item, localizeCompanyProfile(companyProfile, t)),
        client: pdfClient(item),
        invoice: issuing ? { ...item, number: numberToIssue(item) } : item,
        pdfLabels: t('pdf'),
      });
      await updateInvoice(item.id, { sent: true, sentAt: new Date().toISOString() });
    } catch (err) {
      Alert.alert(t('common.error'), err.message);
    } finally {
      setSendingId(null);
    }
  };

  const onShareList = async () => {
    if (!filtered.length) return;
    setSharing(true);
    try {
      await shareInvoiceListPdf({
        company: localizeCompanyProfile(companyProfile, t),
        invoices: filtered,
        issuedDate: formatStatementFileDate(new Date()),
        kind: send.kind,
        client: client?.client,
        pdfLabels: listPdfLabels(t, send.title),
      });
      setPreviewVisible(false);
    } catch (err) {
      Alert.alert(t('common.error'), err.message);
    } finally {
      setSharing(false);
    }
  };

  // The subscription is the administrators' to buy, so an invoicer is only told.
  const openLimit = () => {
    if (invoicer) Alert.alert(t('billing.limitTitle'), t('newInvoice.limitReached'));
    else navigation.navigate('Subscribe');
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        {filtered.length > 0 ? (
          <Pressable style={styles.headerCta} onPress={() => setPreviewVisible(true)}>
            <Ionicons name="send-outline" size={16} color={colors.primary} />
            <Text style={styles.headerCtaText}>{send.cta}</Text>
          </Pressable>
        ) : null}
      </View>

      {limitReached ? (
        <Pressable style={styles.limitBanner} onPress={openLimit} disabled={invoicer}>
          <View style={styles.limitCopy}>
            <Text style={styles.limitTitle}>{t('billing.limitTitle')}</Text>
            <Text style={styles.limitText}>{t('newInvoice.limitReached')}</Text>
          </View>
          {invoicer ? null : <Text style={styles.limitCta}>{t('billing.upgrade')}</Text>}
        </Pressable>
      ) : null}

      {invoices.length > 0 ? (
        <View style={styles.searchRow}>
          <Ionicons name="search" size={16} color={colors.textMuted} />
          {client ? (
            <Pressable
              style={styles.searchChosen}
              onPress={() => setClientKey(null)}
              accessibilityRole="button"
              accessibilityLabel={t('invoiceList.clearClient')}
            >
              <Text style={styles.searchChosenText} numberOfLines={1}>
                {client.client?.fullName}
              </Text>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : (
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t('invoiceList.searchClient')}
              placeholderTextColor={colors.textMuted}
              style={styles.searchInput}
              autoCorrect={false}
              returnKeyType="search"
              clearButtonMode="while-editing"
            />
          )}
        </View>
      ) : null}

      {suggestions.length > 0 ? (
        <View style={styles.suggestions}>
          {suggestions.map((group) => {
            const owed = clientInvoiceSummary(group.invoices).remaining;
            return (
              <Pressable key={group.key} style={styles.suggestion} onPress={() => pickClient(group)}>
                <Ionicons name="person-outline" size={16} color={colors.primary} />
                <Text style={styles.suggestionName} numberOfLines={1}>
                  {group.client?.fullName}
                </Text>
                <Text style={typography.muted}>
                  {owed > 0 ? formatMoney(owed, currency) : t('invoiceList.clientInvoices', { count: group.invoices.length })}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {client ? (
        <>
          <View style={styles.summary}>
            <View style={styles.summaryCell}>
              <Text style={styles.totalLabel}>{t('invoiceList.summaryCount')}</Text>
              <Text style={styles.summaryValue}>{clientSummary.count}</Text>
            </View>
            <View style={styles.summaryCell}>
              <Text style={styles.totalLabel}>{t('invoiceList.summaryInvoiced')}</Text>
              <Text style={styles.summaryValue}>{formatMoney(clientSummary.invoiced, currency)}</Text>
            </View>
            <View style={styles.summaryCell}>
              <Text style={styles.totalLabel}>{t('invoiceList.summaryPaid')}</Text>
              <Text style={styles.summaryValue}>{formatMoney(clientSummary.paid, currency)}</Text>
            </View>
            <View style={styles.summaryCell}>
              <Text style={styles.totalLabel}>{t('invoiceList.summaryRemaining')}</Text>
              <Text style={[styles.summaryValue, clientSummary.remaining > 0 && { color: colors.danger }]}>
                {formatMoney(clientSummary.remaining, currency)}
              </Text>
            </View>
          </View>
          <View style={styles.filterRow}>
            {[
              ['unpaid', t('invoiceList.tabUnpaid')],
              ['all', t('invoiceList.filterAll')],
            ].map(([key, label]) => (
              <Pressable
                key={key}
                style={[styles.filterItem, clientTab === key && styles.filterItemActive]}
                onPress={() => setClientTab(key)}
              >
                <Text style={[styles.filterText, clientTab === key && styles.filterTextActive]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : null}

      {invoices.length > 0 && !client && !query.trim() ? (
        <View style={styles.totals}>
          <View style={styles.totalCard}>
            <Text style={styles.totalLabel}>{t('invoiceList.unpaidTotal')}</Text>
            <Text style={styles.totalValue}>{formatMoney(unpaidInvoiceTotal, currency)}</Text>
          </View>
          <View style={styles.totalCard}>
            <Text style={styles.totalLabel}>{t('invoiceList.paidTotal')}</Text>
            <Text style={styles.totalValue}>{formatMoney(paidInvoiceTotal, currency)}</Text>
          </View>
        </View>
      ) : null}

      {invoices.length > 0 && !client ? (
        <View style={styles.filterRow}>
          <Pressable
            style={[styles.filterItem, statusFilter === 'all' && styles.filterItemActive]}
            onPress={() => setStatusFilter('all')}
          >
            <Text style={[styles.filterText, statusFilter === 'all' && styles.filterTextActive]}>
              {t('invoiceList.filterAll')}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.filterItem, statusFilter === 'unpaid' && styles.filterItemActive]}
            onPress={() => setStatusFilter('unpaid')}
          >
            <Text style={[styles.filterText, statusFilter === 'unpaid' && styles.filterTextActive]}>
              {t('invoiceDetail.statusUnpaid')}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.filterItem, statusFilter === 'paid' && styles.filterItemActive]}
            onPress={() => setStatusFilter('paid')}
          >
            <Text style={[styles.filterText, statusFilter === 'paid' && styles.filterTextActive]}>
              {t('invoiceDetail.statusPaid')}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.filterItem, statusFilter === 'overdue' && styles.filterItemActive]}
            onPress={() => setStatusFilter('overdue')}
          >
            <Text style={[styles.filterText, statusFilter === 'overdue' && styles.filterTextActive]}>
              {t('docs.overdue')}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <FlatList
        ref={listRef}
        data={filtered}
        keyExtractor={(item) => item.id}
        onScrollToIndexFailed={({ index, averageItemLength }) =>
          listRef.current?.scrollToOffset({ offset: index * averageItemLength, animated: true })
        }
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={Keyboard.dismiss}
        refreshControl={
          token ? (
            <RefreshControl
              refreshing={refreshing}
              tintColor={colors.primary}
              onRefresh={async () => {
                // Sends the phone's changes and brings in what was done on the web.
                setRefreshing(true);
                try {
                  await flushQueue();
                } finally {
                  setRefreshing(false);
                }
              }}
            />
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Ionicons name="document-text-outline" size={48} color={colors.textMuted} />
            <Text style={styles.emptyText}>
              {client ? t('invoiceList.clientNoUnpaid') : query.trim() ? t('invoiceList.noMatches') : t('invoiceList.empty')}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const status = paymentStatus(item);
          const visible = visiblePaymentStatus(item);
          const paid = visible === 'paid';
          const late = daysOverdue(item);
          const totals = documentTotals(item);
          const due = remainingOf(item) || (status === 'draft' ? Number(item.total) || 0 : 0);
          const sent = isInvoiceSent(item);
          const canPay = !invoicer && due > 0 && visible !== 'cancelled';
          // Issued invoices are cancelled, not deleted; an invoicer does neither, so only drafts offer it.
          const canDelete = !invoicer || status === 'draft';
          const markPaidOrUnpaid = async () => {
            if (payingId || sendingId) return;
            setPayingId(item.id);
            try {
              let doc = item;
              if (item.lifecycle === 'draft') {
                await issueInvoice(item.id);
                doc = { ...item, lifecycle: 'issued' };
              }
              await togglePaid(doc, {
                addPayment: addInvoicePayment,
                voidPayment: voidInvoicePayment,
                setStatus: (next) => updateInvoice(doc.id, { status: next }),
                payload: fullPaymentPayload(doc),
              });
            } catch (err) {
              Alert.alert(t('common.error'), err.message);
            } finally {
              setPayingId(null);
            }
          };
          return (
            <SwipeableRow
              paid={paid}
              labels={{
                edit: t('common.edit'),
                delete: t('common.delete'),
                markPaid: t('invoiceDetail.statusPaid'),
                markUnpaid: t('invoiceDetail.statusUnpaid'),
                payPartial: t('docs.payPartial'),
              }}
              onPress={() =>
                navigation.navigate(status === 'draft' ? 'EditInvoice' : 'InvoiceDetail', { invoiceId: item.id })
              }
              onEdit={() => navigation.navigate(status === 'draft' ? 'EditInvoice' : 'InvoiceDetail', { invoiceId: item.id })}
              onDelete={!canDelete ? undefined : () => {
                if (status !== 'draft') {
                  Alert.alert(t('common.delete'), item.lifecycle === 'cancelled' ? t('sync.deleteCancelled') : t('sync.deleteIssued'));
                  return;
                }
                Alert.alert(t('invoiceList.deleteConfirmTitle'), t('invoiceList.deleteConfirmMessage'), [
                  { text: t('common.cancel'), style: 'cancel' },
                  {
                    text: t('common.delete'),
                    style: 'destructive',
                    onPress: () => deleteInvoice(item.id),
                  },
                ]);
              }}
              onPartialPay={
                canPay
                  ? () => {
                      void (async () => {
                        if (item.lifecycle === 'draft') await issueInvoice(item.id);
                        setPayId(item.id);
                      })();
                    }
                  : undefined
              }
              onTogglePaid={paid && !invoicer ? markPaidOrUnpaid : undefined}
            >
              <HighlightPulse active={pulseId === item.id}>
              <View style={styles.card}>
              <View style={styles.cardRow}>
                <Text style={styles.invoiceNumber}>{item.number}</Text>
                <Text style={styles.invoiceTotal}>{formatMoney(Number(item.total) || 0, item.currency || currency)}</Text>
              </View>
              <Text style={styles.clientName}>{item.client?.fullName}</Text>
              <View style={styles.cardRow}>
                <Text style={typography.muted}>{item.date}</Text>
                <Text style={typography.muted}>{t('invoiceList.itemsCount', { count: item.items?.length || 0 })}</Text>
              </View>
              <View style={styles.subRow}>
                <Text style={typography.muted}>{item.dueDate || t('pdf.onReceipt')}</Text>
                <StatusCluster
                    sent={sent}
                    sending={sendingId === item.id}
                    paying={payingId === item.id}
                    onSend={() => void onShareInvoice(item)}
                    status={visible}
                    late={late}
                    paidAmount={totals.amountPaid}
                    remaining={due}
                    t={t}
                    onToggle={
                      invoicer
                        ? undefined
                        : () => {
                            if (visible === 'cancelled') return;
                            void markPaidOrUnpaid();
                          }
                    }
                  />
              </View>
              </View>
              </HighlightPulse>
            </SwipeableRow>
          );
        }}
      />
      <Pressable
        style={styles.fab}
        onPress={() => {
          if (limitReached) {
            openLimit();
            return;
          }
          navigation.navigate('NewInvoice');
        }}
        accessibilityRole="button"
        accessibilityLabel={t('tabs.newInvoice')}
      >
        <Ionicons name="add" size={30} color="#fff" />
      </Pressable>
      <PdfPreviewModal
        visible={previewVisible}
        title={send.title}
        html={previewHtml}
        sharing={sharing}
        cancelLabel={t('common.cancel')}
        sendLabel={t('common.send')}
        onCancel={() => setPreviewVisible(false)}
        onSend={onShareList}
      />
      <PaymentModal
        visible={Boolean(payId)}
        doc={invoices.find((item) => item.id === payId)}
        currency={invoices.find((item) => item.id === payId)?.currency || currency}
        onClose={() => setPayId(null)}
        onSave={(payment) => addInvoicePayment(payId, payment)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  headerCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: '#EEF5F7',
  },
  headerCtaText: { color: colors.primary, fontWeight: '800', fontSize: 12 },
  limitBanner: {
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: '#F8E8E4',
    borderWidth: 1,
    borderColor: colors.danger,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  limitCopy: { flex: 1 },
  limitTitle: { fontSize: 13, fontWeight: '800', color: colors.danger, textTransform: 'uppercase' },
  limitText: { marginTop: 4, color: colors.text, fontSize: 13, fontWeight: '600', lineHeight: 18 },
  limitCta: { color: colors.danger, fontWeight: '800', fontSize: 13 },
  totals: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.md, marginBottom: spacing.sm },
  totalCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  totalLabel: { fontSize: 11, fontWeight: '700', color: colors.textMuted, textTransform: 'uppercase' },
  totalValue: { marginTop: 4, fontSize: 18, fontWeight: '700', color: colors.text },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 10 },
  searchChosen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 10 },
  searchChosenText: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
  suggestions: {
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  suggestion: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  suggestionName: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  summary: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  summaryCell: { width: '50%', paddingHorizontal: spacing.md, paddingVertical: 6 },
  summaryValue: { marginTop: 2, fontSize: 16, fontWeight: '700', color: colors.text },
  listContent: { paddingHorizontal: spacing.md, paddingBottom: 96 },
  filterRow: {
    flexDirection: 'row',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  filterItem: {
    flex: 1,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  filterItemActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  filterText: { color: colors.textMuted, fontWeight: '700', fontSize: 12 },
  filterTextActive: { color: '#fff' },
  subRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 },
  statusCluster: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, maxWidth: '72%' },
  highlightOverlay: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: radius.md,
    borderWidth: 2,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  cardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  invoiceNumber: { fontSize: 15, fontWeight: '700', color: colors.primary },
  invoiceTotal: { fontSize: 16, fontWeight: '700', color: colors.text },
  clientName: { fontSize: 15, color: colors.text, marginTop: 4, marginBottom: 4 },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    minHeight: 28,
    minWidth: 72,
    justifyContent: 'center',
  },
  statusUnpaid: { backgroundColor: colors.danger },
  statusPaid: { backgroundColor: '#E7F4EA' },
  statusPartial: {
    backgroundColor: '#FFF6E5',
    borderWidth: 1,
    borderColor: '#E8B84A',
  },
  statusCancelled: { backgroundColor: '#F3F4F4' },
  statusMutedText: { color: colors.textMuted, fontWeight: '800', fontSize: 12 },
  overdue: { marginTop: 4, color: colors.danger, fontSize: 11, fontWeight: '700' },
  statusUnpaidText: { color: '#fff', fontWeight: '800', fontSize: 12 },
  statusPaidText: { color: colors.success, fontWeight: '800', fontSize: 12 },
  statusPartialText: { color: '#8A5A00', fontWeight: '800', fontSize: 12 },
  emptyState: { alignItems: 'center', marginTop: 80, paddingHorizontal: spacing.lg },
  emptyText: { marginTop: spacing.sm, textAlign: 'center', color: colors.textMuted, fontSize: 15 },
  fab: {
    position: 'absolute',
    right: 18,
    bottom: 18,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.accent,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45,
    shadowRadius: 10,
    elevation: 10,
  },
});
