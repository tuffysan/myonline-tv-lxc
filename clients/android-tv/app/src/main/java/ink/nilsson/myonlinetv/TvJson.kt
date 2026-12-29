package ink.nilsson.myonlinetv

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.OffsetDateTime

object TvJson {
    fun objects(a:JSONArray)= (0 until a.length()).mapNotNull{a.optJSONObject(it)}
    fun strings(a:JSONArray?)=if(a==null) emptySet() else (0 until a.length()).map{a.optString(it)}.filter(String::isNotBlank).toSet()
    fun providers(a:JSONArray)=objects(a).map{TvProvider(it.optString("id"),it.optString("name"),it.optString("type"))}
        .filter{it.id.isNotBlank()}
    fun categories(a:JSONArray)=objects(a).map{TvCategory(it.optString("id"),it.optString("name"))}.filter{it.id.isNotBlank()}
    fun channels(a:JSONArray)=objects(a).map{TvItem(id=it.optString("id"),key=it.optString("key"),title=it.optString("name"),
        subtitle=it.optString("group"),image=it.optString("logo"),kind="live",number=it.optString("number"),group=it.optString("group"))}
    fun preferences(o:JSONObject):ChannelVisibility {
        val alias=o.optJSONObject("aliases") ?: JSONObject()
        return ChannelVisibility(strings(o.optJSONArray("hiddenGroups")),strings(o.optJSONArray("hiddenChannels")),
            alias.keys().asSequence().associateWith{alias.optString(it)})
    }
    fun programmes(a:JSONArray)=objects(a).mapNotNull { o ->
        runCatching {
            val start=OffsetDateTime.parse(o.optString("start")).toInstant()
            val stop=OffsetDateTime.parse(o.optString("stop")).toInstant()
            val channel=o.optString("channel")
            if(channel.isBlank()||stop<=start)null else TvProgramme(channel,o.optString("title").ifBlank{"Programme"},start,stop)
        }.getOrNull()
    }
}
