package ink.nilsson.myonlinetv

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

enum class GuideWindow(val label:String, val hours:Int) {
    NOW("Now", 7), TONIGHT("Tonight", 10), TOMORROW("Tomorrow", 24);
    fun start(now:Instant, zone:ZoneId):Instant {
        val local=now.atZone(zone)
        return when(this) {
            NOW -> now
            TONIGHT -> local.toLocalDate().atTime(18,0).atZone(zone).toInstant()
            TOMORROW -> local.toLocalDate().plusDays(1).atStartOfDay(zone).toInstant()
        }
    }
}

data class TvProgramme(val channel:String, val title:String, val start:Instant, val stop:Instant)
data class ChannelVisibility(val hiddenGroups:Set<String> = emptySet(), val hiddenKeys:Set<String> = emptySet(), val aliases:Map<String,String> = emptyMap())

object GuideModel {
    fun normalize(value:String)=value.trim().lowercase(Locale.ROOT)
    fun visible(rows:List<TvItem>, prefs:ChannelVisibility):List<TvItem> {
        val groups=prefs.hiddenGroups.map(::normalize).toSet()
        val keys=prefs.hiddenKeys.map(::normalize).toSet()
        val aliases=prefs.aliases.mapKeys{normalize(it.key)}
        return rows.filter { it.key.isNotBlank() && normalize(it.group) !in groups && normalize(it.key) !in keys }
            .map { it.copy(title=aliases[normalize(it.key)]?.takeIf(String::isNotBlank) ?: it.title) }
            .sortedWith(compareBy<TvItem>{it.number.trim().toDoubleOrNull() ?: Double.MAX_VALUE})
    }
    fun rows(channels:List<TvItem>, programmes:List<TvProgramme>, window:GuideWindow,
             now:Instant, zone:ZoneId, emptyMessage:String):List<TvItem> {
        val anchor=window.start(now,zone)
        val end=anchor.plusSeconds(window.hours*3600L)
        val byId=programmes.filter { it.stop>anchor && it.start<end && it.stop>it.start }
            .groupBy { normalize(it.channel) }
        val formatter=DateTimeFormatter.ofPattern("HH:mm").withZone(zone)
        return channels.map { channel ->
            val schedule=byId[normalize(channel.id)].orEmpty().distinctBy { Triple(it.start,it.stop,it.title) }.sortedBy{it.start}
            val text=schedule.take(if(window==GuideWindow.NOW) 2 else 4).map { p ->
                val label=if(window==GuideWindow.NOW && p.start<=now && p.stop>now) "Now · " else ""
                "$label${formatter.format(p.start)}–${formatter.format(p.stop)}  ${p.title}"
            }.joinToString("\n").ifBlank { emptyMessage }
            channel.copy(kind="guide", subtitle=text)
        }
    }
    fun matches(row:TvItem, query:String):Boolean {
        val q=query.trim()
        return q.isEmpty() || listOf(row.title,row.subtitle,row.number,row.group).any { it.contains(q,true) }
    }
    fun step(channels:List<TvItem>, key:String, delta:Int):TvItem? {
        if(channels.isEmpty())return null
        val index=channels.indexOfFirst { it.key==key }
        if(index<0)return null
        return channels[((index+delta)%channels.size+channels.size)%channels.size]
    }
}
